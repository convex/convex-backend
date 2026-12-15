import { useMemo } from "react";
import { Bar } from "recharts";
import type {
  DailyMetricByProject,
  DailyPerTagMetrics,
} from "hooks/usageMetrics";
import { toNumericUTC } from "@common/lib/format";
import {
  getDailySpend,
  type DailySpend,
  type PricedUsageState,
} from "./lib/usageSpend";
import { DailyChart, selectableBarProps, useChartDays } from "./DailyChart";
import { UsageSkeletonBlock } from "./UsageChartSkeleton";
import { TeamUsageError, UsageDataError } from "./TeamUsageError";
import { SERIES_COLORS } from "./UsageBySeriesChart";
import { usageCsv, useUsageCsvExport } from "./ExportCsvButton";

export type DailySpendSeries = {
  metric: string;
  name: string;
  // A chart color number, as in `fill-chart-line-<color>`.
  color: number;
};

// Spend per day and plan summary metric.
export function getDailySpendRows(
  pricedUsage: PricedUsageState,
  aiGatewayCostByDay: DailyMetricByProject[] | undefined,
  aiGatewayCostFailed: boolean,
  metrics: string[],
): DailySpend | undefined {
  if (
    pricedUsage.status !== "ready" ||
    (aiGatewayCostByDay === undefined && !aiGatewayCostFailed)
  ) {
    return undefined;
  }
  const periods = pricedUsage.summaries.map(({ period, days, teamSummary }) => {
    if (!days) {
      throw new Error("Daily spend needs usage read by day");
    }
    return { period, days, teamSummary };
  });
  const { days, unavailable } = getDailySpend(
    periods,
    metrics.filter((metric) => metric !== "aiGatewayCost"),
  );
  if (!metrics.includes("aiGatewayCost")) return { days, unavailable };
  if (aiGatewayCostByDay === undefined) {
    return { days, unavailable: [...unavailable, "aiGatewayCost"] };
  }
  const byDay = new Map(days.map((row) => [row.ds, row]));
  for (const { ds, value } of aiGatewayCostByDay) {
    const day = byDay.get(ds) ?? { ds, metrics: [] };
    byDay.set(ds, {
      ds,
      metrics: [...day.metrics, { tag: "aiGatewayCost", value }],
    });
  }
  return {
    days: [...byDay.values()].sort((a, b) => a.ds.localeCompare(b.ds)),
    unavailable,
  };
}

export function DailySpendChart({
  spend,
  error,
  series,
  unavailable,
  selectedDate,
  setSelectedDate,
}: {
  spend: DailySpend | undefined;
  error: boolean;
  series: DailySpendSeries[];
  // Titles of the resources whose spend can't be shown.
  unavailable: string[];
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
}) {
  if (error) {
    return <UsageDataError entity="spend" />;
  }
  if (spend === undefined) {
    return <UsageSkeletonBlock className="h-56" />;
  }
  return (
    <>
      {series.length === 0 && unavailable.length === 0 ? (
        <TeamUsageError
          title="No spend"
          description="No on-demand spend for the selected period. This does not include storage and deployment costs."
        />
      ) : (
        <DailySpendBars
          rows={spend.days}
          series={series}
          selectedDate={selectedDate}
          setSelectedDate={setSelectedDate}
        />
      )}
      {unavailable.length > 0 && (
        <p className="text-xs text-content-secondary">
          Spend is unavailable for {unavailable.join(", ")}.
        </p>
      )}
    </>
  );
}

function DailySpendBars({
  rows,
  series,
  selectedDate,
  setSelectedDate,
}: {
  rows: DailyPerTagMetrics[];
  series: DailySpendSeries[];
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
}) {
  const { days } = useChartDays(rows);
  const data = useMemo(() => {
    const byDay = new Map(rows.map((row) => [toNumericUTC(row.ds), row]));
    return days.map((dateNumeric) => {
      const day: Record<string, number> = { dateNumeric };
      for (const { tag, value } of byDay.get(dateNumeric)?.metrics ?? []) {
        day[tag] = (day[tag] ?? 0) + value;
      }
      return day as { dateNumeric: number } & Record<string, number>;
    });
  }, [rows, days]);
  const colorMap = useMemo(
    () =>
      new Map(
        series.map(({ metric, color }) => [metric, SERIES_COLORS[color - 1]]),
      ),
    [series],
  );

  useUsageCsvExport(
    days.length > 0 && series.length > 0
      ? {
          chartName: "spend",
          firstDay: days[0],
          lastDay: days[days.length - 1],
          getCsv: () =>
            usageCsv(
              data,
              ["Resource"],
              series.map(({ metric, name }) => ({
                key: metric,
                pivotValues: [name],
              })),
              "spend",
            ),
        }
      : null,
  );

  return (
    <div className="h-56">
      <DailyChart
        data={data}
        quantityType="spend"
        colorMap={colorMap}
        selectedDate={selectedDate}
      >
        {series.map(({ metric, name, color }) => (
          <Bar
            key={metric}
            dataKey={metric}
            name={name}
            className={SERIES_COLORS[color - 1]}
            stackId="spend"
            isAnimationActive={false}
            {...selectableBarProps(selectedDate, setSelectedDate)}
          />
        ))}
      </DailyChart>
    </div>
  );
}
