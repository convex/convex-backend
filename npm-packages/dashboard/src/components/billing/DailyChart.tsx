import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@ui/cn";
import { useScrollFadeMask } from "@common/lib/useScrollFadeMask";
import { USAGE_LEGEND_STRIPE_CLASS_NAME } from "./UsageLegend";
import {
  BarChart,
  type BarProps,
  CartesianGrid,
  Rectangle,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
  usePlotArea,
} from "recharts";
import { useEvent, useMeasure, useUpdate } from "react-use";
import { toNumericUTC } from "@common/lib/format";
import type { DateRange } from "api/usage";
import {
  QuantityType,
  formatQuantity,
  formatQuantityCompact,
} from "./lib/formatQuantity";
import { yAxisTicks } from "./lib/yAxisTicks";

// To avoid having a bar displayed too wide, we set a minimum amount of days for the chart's x-axis span.
const MIN_DAY_SPAN = 6;

const MS_IN_DAY = 24 * 60 * 60 * 1000;

/**
 * The period being viewed. Usage charts inside it span every day of the
 * period, even the days that have no data yet.
 */
export const UsageChartPeriodContext = createContext<DateRange | null>(null);

/**
 * The days a usage chart shows: the viewed period, widened to include any day
 * with data. Days outside `firstDataDay`..`lastDataDay` are placeholders.
 */
export function useChartDays(rows: { ds: string }[]) {
  const period = useContext(UsageChartPeriodContext);
  return useMemo(() => {
    const dataDays = rows.map(({ ds }) => toNumericUTC(ds));
    const firstDataDay = Math.min(...dataDays);
    const lastDataDay = Math.max(...dataDays);
    const firstDay = period
      ? Math.min(toNumericUTC(period.from), firstDataDay)
      : firstDataDay;
    const lastDay = period
      ? Math.max(toNumericUTC(period.to), lastDataDay)
      : lastDataDay;
    const days = [];
    for (let day = firstDay; day <= lastDay; day += MS_IN_DAY) {
      days.push(day);
    }
    return { days, firstDataDay, lastDataDay };
  }, [rows, period]);
}

// Horizontal gap between the hovered day's column and the tooltip, in pixels.
const TOOLTIP_GAP = 8;
const VIEWPORT_PADDING = 20;
const TOOLTIP_CLEAR_LANE = 40;

type UsageChartTooltipItem = {
  key: string;
  name: React.ReactNode;
  value: number;
  className?: string;
};

/**
 * Renders the tooltip into a portal so it can overflow the chart card. It is
 * anchored to the hovered day's column (beside it, aligned with the top of the
 * chart) so it only moves when the hovered day changes or the chart scrolls.
 */
function PortalTooltip({
  active,
  coordinate,
  chartRef,
  halfDayWidth,
  children,
}: {
  active?: boolean;
  coordinate?: { x: number; y: number };
  chartRef: React.RefObject<HTMLDivElement | null>;
  halfDayWidth: number;
  children: (maxHeight: number) => React.ReactNode;
}) {
  const [tooltipRef, { width: tooltipWidth, height: tooltipHeight }] =
    useMeasure<HTMLDivElement>();
  const plotArea = usePlotArea();
  // A pinned tooltip stays open while the page scrolls. It's placed when its
  // day or size changes and then follows the chart on scroll in any container.
  const update = useUpdate();
  useEvent("scroll", update, window, { capture: true, passive: true });
  const placement = useRef<{
    key: string;
    offset: number;
    maxHeight: number;
  } | null>(null);

  const rect = chartRef.current?.getBoundingClientRect();
  if (!active || !coordinate || !rect || !plotArea) return null;

  const columnCenter = rect.left + coordinate.x;

  let side: "left" | "right" = "right";
  let left = columnCenter + halfDayWidth;
  if (
    left + TOOLTIP_GAP + tooltipWidth >
    window.innerWidth - VIEWPORT_PADDING
  ) {
    side = "left";
    left = Math.max(
      VIEWPORT_PADDING,
      columnCenter - halfDayWidth - TOOLTIP_GAP - tooltipWidth,
    );
  }
  const key = `${coordinate.x}-${tooltipHeight}`;
  if (placement.current?.key !== key) {
    const bottomLimit = Math.min(
      rect.top + plotArea.y + plotArea.height - TOOLTIP_CLEAR_LANE,
      window.innerHeight - VIEWPORT_PADDING,
    );
    placement.current = {
      key,
      offset:
        Math.max(
          VIEWPORT_PADDING,
          Math.min(rect.top, bottomLimit - tooltipHeight),
        ) - rect.top,
      maxHeight: bottomLimit - VIEWPORT_PADDING,
    };
  }
  const top = rect.top + placement.current.offset;

  return createPortal(
    <div
      data-usage-chart-tooltip
      style={{
        position: "fixed",
        left,
        top,
        // Above the usage toolbars (z-20) and below the dashboard header
        // (z-40), so a pinned tooltip scrolls behind the header.
        zIndex: 30,
        visibility: tooltipWidth > 0 ? "visible" : "hidden",
        ...(side === "right"
          ? { paddingLeft: TOOLTIP_GAP }
          : { paddingRight: TOOLTIP_GAP }),
      }}
    >
      <div ref={tooltipRef}>{children(placement.current.maxHeight)}</div>
    </div>,
    document.body,
  );
}

function isOverTooltip(target: EventTarget) {
  return (
    target instanceof Element &&
    target.closest("[data-usage-chart-tooltip]") !== null
  );
}

function UsageChartTooltip({
  date,
  items,
  quantityType,
  listRef,
  striped,
  maxHeight,
}: {
  date: number;
  items: UsageChartTooltipItem[];
  quantityType: QuantityType;
  listRef: React.RefObject<HTMLDivElement | null>;
  striped: boolean;
  maxHeight: number;
}) {
  const rowClassName = cn(
    "col-span-3 -mx-1.5 grid grid-cols-subgrid items-center rounded-sm px-1.5",
    striped ? ["py-1.5", USAGE_LEGEND_STRIPE_CLASS_NAME] : "py-0.5",
  );
  const showTotal = items.length > 1;
  const { ref: scrollRef, style: fadeStyle } =
    useScrollFadeMask<HTMLDivElement>(`${date}-${items.length}`);
  return (
    <div
      style={{ maxHeight }}
      className="flex max-w-96 min-w-48 flex-col rounded-md border bg-background-secondary px-3 py-2 text-xs text-content-primary shadow-md"
    >
      <div className="mb-1.5 font-semibold">
        {new Date(date).toLocaleDateString("en-us", {
          weekday: "short",
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        })}
      </div>
      {/* Keyed by day so each day's list starts at the top. */}
      <div
        key={date}
        ref={(element) => {
          scrollRef.current = element;
          listRef.current = element;
        }}
        style={fadeStyle}
        className="-mx-2 scrollbar grid max-h-63 min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 overflow-y-auto px-2"
      >
        {items.map(({ key, name, value, className }) => (
          <div key={key} className={rowClassName}>
            <svg className="size-2.5" viewBox="0 0 10 10" aria-hidden>
              <circle cx="5" cy="5" r="5" className={className} />
            </svg>
            <span className="truncate text-content-secondary">{name}</span>
            <span className="text-right font-medium tabular-nums">
              {formatQuantity(value, quantityType)}
            </span>
          </div>
        ))}
      </div>
      {showTotal && (
        <div className="mt-1.5 flex justify-between gap-2 border-t pt-1.5 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">
            {formatQuantity(
              items.reduce((sum, { value }) => sum + value, 0),
              quantityType,
            )}
          </span>
        </div>
      )}
    </div>
  );
}

function DailyChartTooltipContent({
  active,
  payload,
  label,
  coordinate,
  tooltipNames,
  colorMap,
  quantityType,
  chartRef,
  halfDayWidth,
  listRef,
  striped,
}: Partial<TooltipContentProps<number, string>> & {
  tooltipNames?: Map<string, React.ReactNode>;
  colorMap?: Map<string, string>;
  quantityType: QuantityType;
  chartRef: React.RefObject<HTMLDivElement | null>;
  halfDayWidth: number;
  listRef: React.RefObject<HTMLDivElement | null>;
  striped: boolean;
}) {
  const items = (payload ?? [])
    .filter(({ value }) => (value as number) > 0)
    .map((dataPoint) => {
      const dataKey = dataPoint.dataKey as string;
      return {
        key: dataKey,
        name: tooltipNames?.get(dataKey) ?? dataPoint.name,
        value: dataPoint.value as number,
        className: colorMap?.get(dataKey),
      };
    })
    // Top of the stack first, matching the bars.
    .reverse();
  if (
    !coordinate ||
    items.length === 0 ||
    label === undefined ||
    label === null
  ) {
    return null;
  }
  return (
    <PortalTooltip
      active={active}
      coordinate={coordinate}
      chartRef={chartRef}
      halfDayWidth={halfDayWidth}
    >
      {(maxHeight) => (
        <UsageChartTooltip
          date={Number(label)}
          items={items}
          quantityType={quantityType}
          listRef={listRef}
          striped={striped}
          maxHeight={maxHeight}
        />
      )}
    </PortalTooltip>
  );
}

// Props for a `DailyChart` bar that selects its day on click or Enter and dims
// the other days' bars while a day is selected.
export function selectableBarProps(
  selectedDate: number | null,
  setSelectedDate: (date: number | null) => void,
): Pick<BarProps, "style" | "tabIndex" | "onClick" | "onKeyDown" | "shape"> {
  const toggleDate = (date: unknown) => {
    if (typeof date === "number") {
      setSelectedDate(date === selectedDate ? null : date);
    }
  };
  return {
    style: { cursor: "pointer" },
    tabIndex: 0,
    onClick: ({ payload }) => toggleDate(payload?.dateNumeric),
    onKeyDown: ({ payload }, _index, event) => {
      if (event?.key === "Enter") toggleDate(payload?.dateNumeric);
    },
    shape: (props: any) => (
      <Rectangle
        {...props}
        opacity={
          selectedDate !== null && selectedDate !== props.dateNumeric ? 0.3 : 1
        }
      />
    ),
  };
}

export function DailyChart({
  data,
  children,
  quantityType,
  colorMap,
  yAxisWidth = 60,
  tooltipNames,
  selectedDate = null,
  striped = false,
}: React.PropsWithChildren<{
  data: { dateNumeric: number }[];
  quantityType: QuantityType;
  colorMap?: Map<string, string>;
  yAxisWidth?: number;
  /** Tooltip names by series `dataKey`. Defaults to each series' `name`. */
  tooltipNames?: Map<string, React.ReactNode>;
  /** The day to highlight, which also keeps its tooltip open. */
  selectedDate?: number | null;
  /** Stripes the tooltip rows, matching a striped legend. */
  striped?: boolean;
}>) {
  const { daysWithValues, minDate, daysCount } = useMemo(() => {
    const values = new Set(data.map(({ dateNumeric }) => dateNumeric));
    const min = Math.min(...values);
    const max = Math.max(...values);
    return {
      daysWithValues: values,
      minDate: min,
      daysCount: Math.max(MIN_DAY_SPAN, (max - min) / MS_IN_DAY) + 1,
    };
  }, [data]);

  const barDataKeys = Children.toArray(children).flatMap((child) =>
    isValidElement<{ dataKey?: unknown }>(child) &&
    typeof child.props.dataKey === "string"
      ? [child.props.dataKey]
      : [],
  );
  const maxDayTotal = Math.max(
    0,
    ...data.map((day) =>
      barDataKeys.reduce((sum, key) => {
        const value = (day as Record<string, unknown>)[key];
        return sum + (typeof value === "number" ? value : 0);
      }, 0),
    ),
  );
  const valueTicks = yAxisTicks(maxDayTotal, quantityType);
  const selectedIndex = data.findIndex(
    ({ dateNumeric }) => dateNumeric === selectedDate,
  );

  const [containerRef, { width: containerWidth }] =
    useMeasure<HTMLDivElement>();
  const chartRef = useRef<HTMLDivElement>(null);
  const tooltipListRef = useRef<HTMLDivElement>(null);
  const onMouseMoveCapture = (event: React.MouseEvent) => {
    if (isOverTooltip(event.target)) {
      event.stopPropagation();
    }
  };
  // Scrolls a long tooltip list with the wheel while the pointer is over the
  // chart. The page scrolls once the list reaches its end. A native listener
  // is used because React's wheel listener is passive and can't prevent the
  // page from scrolling.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return undefined;
    const onWheel = (event: WheelEvent) => {
      const list = tooltipListRef.current;
      if (!list || event.deltaY === 0) return;
      const canScroll =
        event.deltaY > 0
          ? list.scrollTop + list.clientHeight < list.scrollHeight - 1
          : list.scrollTop > 0;
      if (!canScroll) return;
      event.preventDefault();
      list.scrollTop += event.deltaY;
    };
    chart.addEventListener("wheel", onWheel, { passive: false });
    return () => chart.removeEventListener("wheel", onWheel);
  }, []);
  const ticks = useMemo(() => {
    if (containerWidth === 0) {
      return [];
    }

    const graphMargin = 90;
    const minBarWidth = 50;

    const barsWidth = containerWidth - graphMargin;
    const dayWidth = barsWidth / daysCount;
    const daysByTick = Math.ceil(minBarWidth / dayWidth);
    const ticksCount = Math.ceil(daysCount / daysByTick);

    return [...Array(ticksCount).keys()]
      .map((i) => minDate + i * daysByTick * MS_IN_DAY)
      .filter((day) => daysWithValues.has(day));
  }, [containerWidth, daysCount, minDate, daysWithValues]);

  // Approximates the plot area as the container minus the y-axis and the
  // x-axis left padding.
  const halfDayWidth =
    Math.max(0, containerWidth - yAxisWidth - 12) / daysCount / 2;

  return (
    <div ref={containerRef} className="h-full">
      <div
        ref={chartRef}
        style={{ width: "100%", height: "100%" }}
        onMouseMoveCapture={onMouseMoveCapture}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} className="text-xs text-content-primary">
            <CartesianGrid
              className="stroke-content-tertiary/30"
              vertical={false}
              strokeWidth={1}
              syncWithTicks
            />
            <XAxis
              scale="time"
              type="number"
              domain={[
                minDate - MS_IN_DAY / 2,
                minDate + (daysCount - 1) * MS_IN_DAY + MS_IN_DAY / 2,
              ]}
              axisLine={false}
              tickSize={0}
              tick={{
                fill: "currentColor",
              }}
              ticks={ticks}
              dataKey="dateNumeric"
              padding={{ left: 12 }}
              tickFormatter={(dateNumeric) =>
                new Date(dateNumeric).toLocaleDateString("en-us", {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                })
              }
            />
            <YAxis
              domain={[0, valueTicks[valueTicks.length - 1]]}
              ticks={valueTicks}
              interval={0}
              axisLine={false}
              tickSize={0}
              tickFormatter={(value) =>
                formatQuantityCompact(value, quantityType)
              }
              padding={{ top: 8, bottom: 8 }}
              tick={{
                fill: "currentColor",
              }}
              style={{
                fontVariantNumeric: "tabular-nums",
              }}
              width={yAxisWidth}
            />
            <Tooltip
              isAnimationActive={false}
              // A selected day keeps its tooltip open until another day is
              // clicked.
              trigger={selectedDate === null ? "hover" : "click"}
              active={selectedDate === null ? undefined : true}
              defaultIndex={selectedIndex === -1 ? undefined : selectedIndex}
              cursor={{
                fill: undefined, // Set in globals.css
              }}
              content={
                <DailyChartTooltipContent
                  tooltipNames={tooltipNames}
                  colorMap={colorMap}
                  quantityType={quantityType}
                  chartRef={chartRef}
                  halfDayWidth={halfDayWidth}
                  listRef={tooltipListRef}
                  striped={striped}
                />
              }
            />
            {children}
            {selectedDate !== null && (
              <ReferenceArea
                x1={selectedDate - MS_IN_DAY / 2}
                x2={selectedDate + MS_IN_DAY / 2}
                fill="currentColor"
                fillOpacity={0.06}
                ifOverflow="hidden"
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
