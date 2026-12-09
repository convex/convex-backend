import { useMemo } from "react";
import groupBy from "lodash/groupBy";
import sumBy from "lodash/sumBy";
import { toNumericUTC } from "@common/lib/format";
import { Bar, Rectangle, ReferenceArea } from "recharts";
import { UsageNoDataError } from "./TeamUsageError";
import { QuantityType, formatQuantity } from "./lib/formatQuantity";
import { cn } from "@ui/cn";
import { DailyChart, useChartDays } from "./DailyChart";

// When there is only a data point, we have to set the bar width manually to make it appear (https://github.com/recharts/recharts/issues/3640).
// This value has been measured manually on a desktop screen size, but it should also look good in other contexts where there is only one bar.
const SINGLE_BAR_WIDTH = 91;

const MS_IN_DAY = 24 * 60 * 60 * 1000;

// Colors for series - we'll cycle through these
const SERIES_COLORS = [
  "fill-chart-line-1",
  "fill-chart-line-2",
  "fill-chart-line-3",
  "fill-chart-line-4",
  "fill-chart-line-5",
  "fill-chart-line-6",
  "fill-chart-line-7",
  "fill-chart-line-8",
];

export const REST_SERIES = "_rest";

export type UsageSeriesRow = { ds: string; series: string; value: number };

export type SeriesLabelComponent = React.ComponentType<{ series: string }>;

const SERIES_KEY_PREFIX = "series_";

interface SeriesDetailItem {
  series: string;
  value: number;
  sortValue?: number;
  color: string;
}

function SeriesDetailRow({
  item,
  total,
  quantityType,
  SeriesLabel,
  striped,
}: {
  item: SeriesDetailItem;
  total: number;
  quantityType: QuantityType;
  SeriesLabel: SeriesLabelComponent;
  striped: boolean;
}) {
  const percentage = total > 0 ? (item.value / total) * 100 : 0;

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4 rounded-sm px-2 text-sm hover:bg-slate-900/5 dark:hover:bg-white/5",
        striped
          ? "py-1.5 even:bg-slate-900/2.5 dark:even:bg-white/2.5"
          : "py-1",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          className="size-2.5 shrink-0 rounded-full"
          style={{
            backgroundColor: `var(--color-${item.color.replace("fill-", "")})`,
          }}
        />
        <span className="truncate">
          <SeriesLabel series={item.series} />
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-3 tabular-nums">
        <span>{formatQuantity(item.value, quantityType)}</span>
        <span className="w-12 text-right opacity-70">
          {percentage.toFixed(1)}%
        </span>
      </span>
    </div>
  );
}

/**
 * Daily bars stacked by series (projects, functions, ...), with a legend that
 * lists each series' total. The `_rest` series always stacks last.
 */
export function UsageBySeriesChart({
  rows,
  quantityType = "unit",
  isGauge = false,
  selectedDate,
  setSelectedDate,
  SeriesLabel,
  LegendLabel = SeriesLabel,
  striped = false,
}: {
  rows: UsageSeriesRow[];
  quantityType?: QuantityType;
  /** If true, total shows the most recent day's value instead of summing all days */
  isGauge?: boolean;
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
  SeriesLabel: SeriesLabelComponent;
  /** The series' label in the legend, when it differs from the chart tooltip's. */
  LegendLabel?: SeriesLabelComponent;
  /** Alternates the legend rows' background, for multi-line legend labels. */
  striped?: boolean;
}) {
  const { days, firstDataDay, lastDataDay } = useChartDays(rows);
  const { chartData, seriesKeys, totalBySeries } = useMemo(() => {
    const bySeries = groupBy(rows, (row) => row.series);
    const seriesTotals = Object.entries(bySeries).map(
      ([series, seriesRows]) => ({
        series,
        total: sumBy(seriesRows, (row) => row.value),
      }),
    );

    // Sorted by quantity for stacking (largest at bottom) and the legend.
    const sortedSeries = [...seriesTotals]
      .sort((a, b) => {
        if (a.series === REST_SERIES) return 1;
        if (b.series === REST_SERIES) return -1;
        return b.total - a.total;
      })
      .map((p) => p.series);

    const filledData: any[] = [];

    for (const date of days) {
      if (date < firstDataDay || date > lastDataDay) {
        filledData.push({ dateNumeric: date });
        continue;
      }
      const dayRows = rows.filter(({ ds }) => toNumericUTC(ds) === date);
      const dataPoint: any = {
        dateNumeric: date,
      };

      for (const series of sortedSeries) {
        dataPoint[`${SERIES_KEY_PREFIX}${series}`] = sumBy(
          dayRows.filter((r) => r.series === series),
          (r) => r.value,
        );
      }

      filledData.push(dataPoint);
    }

    const totals: Record<string, number> = Object.fromEntries(
      seriesTotals.map((p) => [p.series, p.total]),
    );

    // For gauge metrics, compute totals from the most recent day
    let displayTotals = totals;
    const lastDay = filledData.find(
      ({ dateNumeric }) => dateNumeric === lastDataDay,
    );
    if (isGauge && lastDay) {
      displayTotals = Object.fromEntries(
        sortedSeries.map((series) => [
          series,
          (lastDay[`${SERIES_KEY_PREFIX}${series}`] as number) || 0,
        ]),
      );
    }

    return {
      chartData: filledData,
      seriesKeys: sortedSeries,
      totalBySeries: displayTotals,
    };
  }, [rows, isGauge, days, firstDataDay, lastDataDay]);

  const colorMap = useMemo(() => {
    const map = new Map<string, string>();
    seriesKeys.forEach((series, index) => {
      map.set(
        `${SERIES_KEY_PREFIX}${series}`,
        SERIES_COLORS[index % SERIES_COLORS.length],
      );
    });
    return map;
  }, [seriesKeys]);

  const tooltipNames = useMemo(
    () =>
      new Map(
        seriesKeys.map((series) => [
          `${SERIES_KEY_PREFIX}${series}`,
          <SeriesLabel key={series} series={series} />,
        ]),
      ),
    [seriesKeys, SeriesLabel],
  );

  // Items for the inline list: show day values when a date is selected, totals otherwise
  const detailItems = useMemo((): SeriesDetailItem[] => {
    if (selectedDate !== null) {
      const dataPoint = chartData.find((d) => d.dateNumeric === selectedDate);
      if (dataPoint) {
        return seriesKeys.map((series, index) => ({
          series,
          value: (dataPoint[`${SERIES_KEY_PREFIX}${series}`] as number) || 0,
          sortValue: totalBySeries[series] || 0,
          color: SERIES_COLORS[index % SERIES_COLORS.length],
        }));
      }
    }

    return seriesKeys.map((series, index) => ({
      series,
      value: totalBySeries[series] || 0,
      color: SERIES_COLORS[index % SERIES_COLORS.length],
    }));
  }, [selectedDate, chartData, seriesKeys, totalBySeries]);

  const detailTotal = useMemo(
    () => detailItems.reduce((sum, item) => sum + item.value, 0),
    [detailItems],
  );

  if (!rows.some((row) => row.value > 0)) {
    return <UsageNoDataError />;
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="h-56">
        <DailyChart
          data={chartData}
          quantityType={quantityType}
          colorMap={colorMap}
          yAxisWidth={quantityType === "actionCompute" ? 80 : 60}
          hideTooltip={selectedDate !== null}
          tooltipNames={tooltipNames}
        >
          {seriesKeys.map((series, index) => {
            const color = SERIES_COLORS[index % SERIES_COLORS.length];

            return (
              <Bar
                key={series}
                dataKey={`${SERIES_KEY_PREFIX}${series}`}
                className={color}
                name={` `} // Space for consistent tooltip formatting
                barSize={chartData.length === 1 ? SINGLE_BAR_WIDTH : undefined}
                isAnimationActive={false}
                stackId="stack"
                style={{ cursor: "pointer" }}
                tabIndex={0}
                onClick={(data) => {
                  if (typeof data.payload?.dateNumeric === "number") {
                    setSelectedDate(
                      data.payload.dateNumeric === selectedDate
                        ? null
                        : data.payload.dateNumeric,
                    );
                  }
                }}
                onKeyDown={(data, _idx, event) => {
                  if (event?.key === "Enter") {
                    if (typeof data.payload?.dateNumeric === "number") {
                      setSelectedDate(
                        data.payload.dateNumeric === selectedDate
                          ? null
                          : data.payload.dateNumeric,
                      );
                    }
                  }
                }}
                shape={(props: any) => {
                  const { dateNumeric } = props;
                  const isDimmed =
                    selectedDate !== null && selectedDate !== dateNumeric;

                  return <Rectangle {...props} opacity={isDimmed ? 0.3 : 1} />;
                }}
              />
            );
          })}
          {selectedDate !== null && (
            <ReferenceArea
              x1={selectedDate - MS_IN_DAY / 2}
              x2={selectedDate + MS_IN_DAY / 2}
              fill="currentColor"
              fillOpacity={0.06}
              ifOverflow="hidden"
            />
          )}
        </DailyChart>
      </div>

      {/* Caps the legend so a long list scrolls inside the card, which keeps
          the chart above it on screen. */}
      <div className="scrollbar flex max-h-[max(10rem,calc(100dvh-38rem))] flex-col gap-1 overflow-y-auto">
        {detailItems
          .filter((item) => (item.sortValue ?? item.value) > 0)
          .sort((a, b) => {
            if (a.series === REST_SERIES) return 1;
            if (b.series === REST_SERIES) return -1;
            return (b.sortValue ?? b.value) - (a.sortValue ?? a.value);
          })
          .map((item, index) => (
            <SeriesDetailRow
              key={index}
              item={item}
              total={detailTotal}
              quantityType={quantityType}
              SeriesLabel={LegendLabel}
              striped={striped}
            />
          ))}
      </div>
    </div>
  );
}
