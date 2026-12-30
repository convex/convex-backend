import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { format } from "date-fns";
import { useScrollFadeMask } from "@common/lib/useScrollFadeMask";
import {
  FunctionRateHeatmapData,
  useTopKFunctionRateHeatmap,
} from "@common/lib/appMetrics";
import {
  shortFunctionLabels,
  shortLabelFunction,
} from "@common/features/health/components/ShortFunctionLabel";
import {
  displayName,
  functionIdentifierFromValue,
} from "@common/lib/functions/generateFileTree";
import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";
import { LoadingTransition } from "@ui/Loading";
import { Spinner } from "@ui/Spinner";
import { Button } from "@ui/Button";
import {
  CACHE_HIT_RATE_BUCKETS,
  FAILURE_RATE_BUCKETS,
  bucketOf,
} from "@common/lib/charts/heatmapBuckets";

export type CategoricalHeatmapKind = "cacheHitRate" | "failureRate";

// 10 stops of viridis, which is perceptually uniform and colorblind-safe,
// sampled from 0.15 to 0.9. The darkest purples are left out so low values
// stand apart from the card background and from cells without data.
const VIRIDIS_STOPS = [
  "#44347E",
  "#3D4D89",
  "#33638D",
  "#2A788E",
  "#228D8C",
  "#22A087",
  "#33B47A",
  "#56C566",
  "#85D34A",
  "#BDDF26",
] as const;

type KindConfig = {
  legendLabel: string;
  tooltipLabel: string;
  emptyMessage: string;
  restLabel: (isRestOnly: boolean) => string;
  restAccessibleLabel: (isRestOnly: boolean) => string;
  accessibleMetricName: string;
  // The upper bound (inclusive), in percent, of each of the ramp's 10
  // buckets, from low values to high.
  bucketUpperBounds: readonly number[];
  // Higher is better for cache hit rate, so 100% gets the light end of the
  // ramp; failure rate flips it so 0% is light.
  higherIsBetter: boolean;
  // Values labeled under the legend's color bar. Each is 0 or a bucket bound.
  legendTicks: readonly number[];
  // Row sort direction: "worst first" means ascending for cache hit rate
  // (lowest hit % is worst) and descending for failure rate (highest fail %
  // is worst). `_rest` is sorted alongside the other rows by its own avg.
  sortDirection: "ascending" | "descending";
};

const KIND_CONFIG: Record<CategoricalHeatmapKind, KindConfig> = {
  cacheHitRate: {
    legendLabel: "Hit rate",
    tooltipLabel: "Hit rate",
    emptyMessage: "Data will appear here as your queries are called.",
    restLabel: (isRestOnly) => (isRestOnly ? "All Queries" : "Other"),
    restAccessibleLabel: (isRestOnly) =>
      isRestOnly ? "all queries" : "all other queries",
    accessibleMetricName: "cache hit rate",
    bucketUpperBounds: CACHE_HIT_RATE_BUCKETS,
    higherIsBetter: true,
    legendTicks: [0, 50, 100],
    sortDirection: "ascending",
  },
  failureRate: {
    legendLabel: "Failure rate",
    tooltipLabel: "Failure rate",
    emptyMessage: "Data will appear here as your functions run.",
    restLabel: (isRestOnly) => (isRestOnly ? "All Functions" : "Other"),
    restAccessibleLabel: (isRestOnly) =>
      isRestOnly ? "all functions" : "all other functions",
    accessibleMetricName: "failure rate",
    bucketUpperBounds: FAILURE_RATE_BUCKETS,
    higherIsBetter: false,
    legendTicks: [0, 1, 5, 20, 100],
    sortDirection: "descending",
  },
};

function bucketColor(config: KindConfig, bucket: number) {
  return VIRIDIS_STOPS[
    config.higherIsBetter ? bucket : VIRIDIS_STOPS.length - 1 - bucket
  ];
}

// Rows with no data (all null cells) sort last regardless of direction.
function rowAvg(row: FunctionRateHeatmapData["rows"][number]): number | null {
  let sum = 0;
  let count = 0;
  for (const cell of row.cells) {
    if (cell.value !== null) {
      sum += cell.value;
      count += 1;
    }
  }
  return count === 0 ? null : sum / count;
}

function sortRows(
  rows: FunctionRateHeatmapData["rows"],
  direction: "ascending" | "descending",
): FunctionRateHeatmapData["rows"] {
  return [...rows].sort((a, b) => {
    const avgA = rowAvg(a);
    const avgB = rowAvg(b);
    if (avgA === null && avgB === null) return 0;
    if (avgA === null) return 1;
    if (avgB === null) return -1;
    return direction === "ascending" ? avgA - avgB : avgB - avgA;
  });
}

// Target cell width for the heatmap, in px. The actual cell width depends on
// how many cells fit in the available cells column; we pick `numBuckets` so the
// per-cell width lands as close to this as possible.
const TARGET_CELL_WIDTH_PX = 30;
// Approximate label-column footprint (label width + grid gap + container
// horizontal padding) used to estimate the cells column width before render.
// Slightly conservative — it's better to undershoot and get cells a bit wider
// than 30px than to overshoot and crush the labels.
const LABEL_COLUMN_ALLOWANCE_PX = 180;
// Backend caps `num_buckets` at 60 (one cell per minute over the 60-minute
// window — finer than the 1-minute counter buckets causes aliasing).
const MAX_BUCKETS = 60;
const MIN_BUCKETS = 4;
// Initial top-K and the step each "View more" click adds. Backend caps k at
// 25, which is exactly 5 × 5.
const INITIAL_K = 5;
const K_STEP = 5;
const MAX_K = 25;

const METRIC_TO_HEATMAP_KIND: Record<
  "cacheHitPercentage" | "failurePercentage",
  CategoricalHeatmapKind
> = {
  cacheHitPercentage: "cacheHitRate",
  failurePercentage: "failureRate",
};

export function FunctionRateHeatmapView({
  metricKind,
}: {
  metricKind: "cacheHitPercentage" | "failurePercentage";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [numBuckets, setNumBuckets] = useState(12);
  const [k, setK] = useState(INITIAL_K);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const cellsWidth = Math.max(
        0,
        entry.contentRect.width - LABEL_COLUMN_ALLOWANCE_PX,
      );
      const desired = Math.round(cellsWidth / TARGET_CELL_WIDTH_PX);
      setNumBuckets(Math.max(MIN_BUCKETS, Math.min(MAX_BUCKETS, desired)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const data = useTopKFunctionRateHeatmap(metricKind, k, numBuckets);
  // Only offer "View more" when the backend returned a full page — if it
  // returned fewer rows than we asked for, we already have every function.
  // Same signal lets us drop the `_rest` aggregate: if `nonRestRowCount < k`
  // then no functions exist outside the page, so `_rest` is redundant.
  // When `_rest` is the only row it's the "all queries" aggregate, so keep it.
  const nonRestRowCount =
    data?.rows.filter((r) => r.key !== "_rest").length ?? 0;
  const canViewMore = k < MAX_K && nonRestRowCount >= k;
  const shouldHideRest = nonRestRowCount > 0 && nonRestRowCount < k;
  const displayData =
    shouldHideRest && data
      ? { ...data, rows: data.rows.filter((r) => r.key !== "_rest") }
      : data;
  return (
    <div ref={containerRef} className="flex size-full">
      <CategoricalHeatmap
        data={displayData}
        kind={METRIC_TO_HEATMAP_KIND[metricKind]}
        onViewMore={
          canViewMore
            ? () => setK((prev) => Math.min(prev + K_STEP, MAX_K))
            : undefined
        }
      />
    </div>
  );
}

export function CategoricalHeatmap({
  data,
  kind,
  onViewMore,
}: {
  data: FunctionRateHeatmapData | undefined | null;
  kind: CategoricalHeatmapKind;
  onViewMore?: () => void;
}) {
  const config = KIND_CONFIG[kind];
  return (
    <div className="flex size-full min-h-52 flex-col">
      <LoadingTransition
        loadingProps={{
          fullHeight: false,
          className: "h-full w-full",
          shimmer: false,
        }}
        loadingState={
          <div className="flex size-full items-center justify-center">
            <Spinner className="m-auto size-12" />
          </div>
        }
      >
        {data === null ? (
          <div className="flex size-full items-center justify-center px-12 text-center text-sm text-content-secondary">
            {config.emptyMessage}
          </div>
        ) : data === undefined ? null : (
          <HeatmapGrid data={data} config={config} onViewMore={onViewMore} />
        )}
      </LoadingTransition>
    </div>
  );
}

// Width bounds for the label column, in px. Below MIN, names are too short
// to be useful; above MAX, the column wastes space.
const MIN_LABEL_PX = 60;
const MAX_LABEL_PX = 210;
// Minimum px we want to reserve for the cells column so the heatmap stays
// readable even when function names are long.
const MIN_CELLS_PX = 220;

function HeatmapGrid({
  data,
  config,
  onViewMore,
}: {
  data: FunctionRateHeatmapData;
  config: KindConfig;
  onViewMore?: () => void;
}) {
  const isRestOnly = data.rows.length === 1 && data.rows[0].key === "_rest";
  const sortedRows = useMemo(
    () => sortRows(data.rows, config.sortDirection),
    [data.rows, config.sortDirection],
  );
  const labels = useMemo(
    () =>
      shortFunctionLabels(
        data.rows
          .filter(({ key }) => key !== "_rest")
          .map(({ key }) => shortLabelFunction(key)),
        "left",
      ),
    [data.rows],
  );
  const restLabel = data.rows.some(({ key }) => key === "_rest")
    ? config.restLabel(isRestOnly)
    : null;
  // "View more" sits in the time-axis row's label slot so showing the button
  // doesn't cost us a data row.
  const showViewMore = Boolean(onViewMore);
  const { bucketStartTimes } = data;
  const first = bucketStartTimes[0];
  const last = bucketStartTimes[bucketStartTimes.length - 1];
  const middle = bucketStartTimes[Math.floor(bucketStartTimes.length / 2)];
  // Bucket end is the next bucket's start; the trailing bucket assumes the
  // same width as the rest of the series.
  const bucketDurationMs =
    bucketStartTimes.length >= 2
      ? bucketStartTimes[1].getTime() - bucketStartTimes[0].getTime()
      : 0;

  const containerRef = useRef<HTMLDivElement>(null);
  const [labelBudgetPx, setLabelBudgetPx] = useState(MAX_LABEL_PX);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      setLabelBudgetPx(Math.max(0, entry.contentRect.width - MIN_CELLS_PX));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const measureRef = useRef<HTMLDivElement>(null);
  const [widestLabelPx, setWidestLabelPx] = useState(MAX_LABEL_PX);
  // Observed rather than measured once, so the column widens when the web
  // font finishes loading.
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(() => setWidestLabelPx(el.offsetWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const {
    ref: scrollRef,
    refresh: refreshFade,
    style: fadeStyle,
  } = useScrollFadeMask<HTMLDivElement>(sortedRows.length);
  // On mount (and whenever row count changes), scroll to the bottom so the
  // user sees the last (worst-performing) rows first. Without this, the
  // default scrollTop=0 would land us at the top with the bottom fade on.
  // We also sync the fade state in the same layout pass so the first paint
  // after scrolling doesn't flash the wrong fade.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    refreshFade();
  }, [sortedRows.length, scrollRef, refreshFade]);
  // Rows and the timestamp row live in separate grids so only the rows can
  // scroll. Both grids use the same fixed label-column width so their cells
  // columns line up — an `auto` column would size independently per grid.
  // The extra pixel keeps the outer `truncate` from clipping the widest
  // label's last character to subpixel rounding.
  const labelColumnPx = Math.max(
    MIN_LABEL_PX,
    Math.min(MAX_LABEL_PX, labelBudgetPx, widestLabelPx + 1),
  );
  const gridColumns = `${labelColumnPx}px minmax(0, 1fr)`;

  // One cell is in the tab order at a time; arrow keys move between cells and
  // focusing a cell shows its tooltip.
  const gridRef = useRef<HTMLDivElement>(null);
  // Tracked by row key, since refreshed data can reorder the rows.
  const [activeCell, setActiveCell] = useState<{
    key: string | null;
    column: number;
  }>({ key: null, column: 0 });
  const rowCount = sortedRows.length;
  const columnCount = bucketStartTimes.length;
  const activeRow = Math.max(
    0,
    sortedRows.findIndex(({ key }) => key === activeCell.key),
  );
  const activeColumn = Math.min(activeCell.column, columnCount - 1);
  const onGridKeyDown = (event: React.KeyboardEvent) => {
    const moves: Record<string, [number, number]> = {
      ArrowUp: [activeRow - 1, activeColumn],
      ArrowDown: [activeRow + 1, activeColumn],
      ArrowLeft: [activeRow, activeColumn - 1],
      ArrowRight: [activeRow, activeColumn + 1],
      Home: [activeRow, 0],
      End: [activeRow, columnCount - 1],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const row = Math.max(0, Math.min(rowCount - 1, move[0]));
    const column = Math.max(0, Math.min(columnCount - 1, move[1]));
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-cell="${row}-${column}"]`)
      ?.focus();
  };

  return (
    <div
      ref={containerRef}
      className="relative flex size-full flex-col gap-1 px-2 pt-1 pb-2"
    >
      <div
        ref={measureRef}
        aria-hidden
        inert
        className="invisible absolute top-0 left-0 flex h-0 w-max flex-col overflow-hidden text-xs"
      >
        {[...labels].map(([key, { label }]) => (
          <div key={key} className="flex w-max">
            {label}
          </div>
        ))}
        {restLabel && <span className="w-max">{restLabel}</span>}
      </div>
      <div
        ref={scrollRef}
        className="scrollbar flex scrollbar-gutter-stable flex-col overflow-y-auto pr-1"
        style={{ ...fadeStyle, maxHeight: "9rem" }}
      >
        <div
          ref={gridRef}
          role="grid"
          aria-label={`${config.tooltipLabel} by function`}
          tabIndex={-1}
          onKeyDown={onGridKeyDown}
          className="grid items-end gap-x-2"
          style={{ gridTemplateColumns: gridColumns, rowGap: "2px" }}
        >
          {sortedRows.map((row, rowIndex) => (
            <HeatmapRow
              key={row.key}
              row={row}
              rowIndex={rowIndex}
              activeColumn={rowIndex === activeRow ? activeColumn : null}
              onFocusCell={(column) => setActiveCell({ key: row.key, column })}
              isRestOnly={isRestOnly}
              bucketDurationMs={bucketDurationMs}
              label={labels.get(row.key)?.label}
              config={config}
            />
          ))}
        </div>
      </div>
      {bucketStartTimes.length > 0 && (
        <div
          className="grid items-center gap-x-2"
          style={{ gridTemplateColumns: gridColumns }}
        >
          <div className="flex pb-1">
            {showViewMore ? <ViewMoreButton onClick={onViewMore!} /> : null}
          </div>
          <div className="flex justify-between pt-1 text-[11px] text-content-primary">
            <span>{format(first, "p")}</span>
            <span>{format(middle, "p")}</span>
            <span>{format(last, "p")}</span>
          </div>
        </div>
      )}
      <Legend config={config} />
    </div>
  );
}

function ViewMoreButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="unstyled"
      onClick={onClick}
      aria-label="Show more functions"
      className="text-[11px] text-content-secondary underline hover:text-content-primary"
    >
      View more
    </Button>
  );
}

function HeatmapRow({
  row,
  rowIndex,
  activeColumn,
  onFocusCell,
  isRestOnly,
  bucketDurationMs,
  label,
  config,
}: {
  row: FunctionRateHeatmapData["rows"][number];
  rowIndex: number;
  /** The column of the cell in the tab order, when it's in this row. */
  activeColumn: number | null;
  onFocusCell: (column: number) => void;
  isRestOnly: boolean;
  bucketDurationMs: number;
  label: ReactNode;
  config: KindConfig;
}) {
  const accessibleLabel =
    row.key === "_rest"
      ? config.restAccessibleLabel(isRestOnly)
      : displayName(functionIdentifierFromValue(row.key).identifier);
  return (
    <>
      {/* Hidden from screen readers, which get the name from the row's label. */}
      <div
        aria-hidden
        className="truncate text-left text-xs text-content-secondary"
      >
        {row.key === "_rest" ? (
          <span>{config.restLabel(isRestOnly)}</span>
        ) : (
          label
        )}
      </div>
      <div
        role="row"
        aria-label={`${config.tooltipLabel} for ${accessibleLabel}`}
        className="flex items-center gap-0.5"
      >
        {row.cells.map((cell, i) => (
          <Cell
            key={i}
            id={`${rowIndex}-${i}`}
            isActive={activeColumn === i}
            onFocus={() => onFocusCell(i)}
            time={cell.time}
            value={cell.value}
            accessibleLabel={accessibleLabel}
            bucketDurationMs={bucketDurationMs}
            config={config}
          />
        ))}
      </div>
    </>
  );
}

function Cell({
  id,
  isActive,
  onFocus,
  time,
  value,
  accessibleLabel,
  bucketDurationMs,
  config,
}: {
  /** `row-column`, for arrow-key navigation. */
  id: string;
  isActive: boolean;
  onFocus: () => void;
  time: Date;
  value: number | null;
  accessibleLabel: string;
  bucketDurationMs: number;
  config: KindConfig;
}) {
  const endTime = new Date(time.getTime() + bucketDurationMs);
  const range =
    bucketDurationMs > 0
      ? `${format(time, "p")} – ${format(endTime, "p")}`
      : format(time, "p");
  const formattedValue =
    value === null ? null : value.toFixed(value % 1 === 0 ? 0 : 1);
  const tip = (
    <span>
      <span className="font-medium">{range}</span>
      <br />
      {value === null
        ? "No data"
        : `${config.tooltipLabel}: ${formattedValue}%`}
    </span>
  );
  const ariaLabel =
    value === null
      ? `${accessibleLabel}, ${range}: no data`
      : `${accessibleLabel}, ${range}: ${config.accessibleMetricName} ${formattedValue}%`;

  return (
    // Beside the cell so it doesn't cover the rows below. It flips to the left
    // near the viewport's edge.
    <Tooltip
      tip={tip}
      side="right"
      asChild
      className="flex-1"
      contentClassName="pointer-events-none"
      disableHoverableContent
    >
      <div
        role="gridcell"
        data-cell={id}
        tabIndex={isActive ? 0 : -1}
        onFocus={onFocus}
        // Cells without data are outlined, so they don't read as a low value.
        className={cn(
          "focus-visible:ring-2 focus-visible:ring-border-selected",
          value === null && "ring-1 ring-content-tertiary/40 ring-inset",
        )}
        style={{
          background:
            value === null
              ? undefined
              : bucketColor(config, bucketOf(config.bucketUpperBounds, value)),
          height: 22,
          borderRadius: 1,
        }}
        aria-label={ariaLabel}
      />
    </Tooltip>
  );
}

function Legend({ config }: { config: KindConfig }) {
  const { bucketUpperBounds, legendTicks } = config;
  const position = (tick: number) =>
    tick === 0
      ? 0
      : (bucketUpperBounds.indexOf(tick) + 1) / bucketUpperBounds.length;
  return (
    <div
      role="img"
      aria-label={`Color scale for ${config.accessibleMetricName}, from 0% to 100%`}
      className="mt-auto flex items-start gap-2 text-[11px] text-content-secondary"
    >
      <span className="shrink-0 leading-3">{config.legendLabel}</span>
      <div aria-hidden="true" className="w-full max-w-[220px] pb-4">
        <div className="flex h-3 overflow-hidden rounded-sm">
          {bucketUpperBounds.map((_, bucket) => (
            <div
              key={bucket}
              className="flex-1"
              style={{ background: bucketColor(config, bucket) }}
            />
          ))}
        </div>
        <div className="relative">
          {legendTicks.map((tick) => {
            const at = position(tick);
            return (
              <span
                key={tick}
                className="absolute top-0.5"
                style={{
                  left: `${at * 100}%`,
                  transform:
                    at === 0
                      ? undefined
                      : at === 1
                        ? "translateX(-100%)"
                        : "translateX(-50%)",
                }}
              >
                {tick}%
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
