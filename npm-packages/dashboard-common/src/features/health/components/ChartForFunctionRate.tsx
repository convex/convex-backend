import { ChartData } from "@common/lib/charts/types";
import { useDeployMarkers } from "@common/lib/charts/useDeployMarkers";
import {
  MetricsChartSkeleton,
  MetricsLineChart,
} from "@common/elements/MetricsLineChart";
import {
  type MetricFormat,
  metricFormats,
} from "@common/lib/charts/metricFormats";
import { displayName } from "@common/lib/functions/generateFileTree";
import {
  type ShortFunctionLabelInfo,
  type ShortLabelFunction,
  shortFunctionLabels,
  shortLabelFunction,
} from "@common/features/health/components/ShortFunctionLabel";

type Kind =
  | "cacheHitRate"
  | "failureRate"
  | "schedulerStatus"
  | "functionConcurrency"
  | "activeSubscriptions"
  | "functionCalls"
  | "subscriptionInvalidations";

const FORMAT_BY_KIND: Record<Kind, MetricFormat> = {
  cacheHitRate: metricFormats.fullPercent,
  failureRate: metricFormats.percent,
  schedulerStatus: metricFormats.minutes,
  functionConcurrency: metricFormats.count,
  activeSubscriptions: metricFormats.count,
  functionCalls: metricFormats.count,
  subscriptionInvalidations: metricFormats.count,
};

const LABEL_BY_KIND: Record<Kind, string> = {
  cacheHitRate: "Cache hit rate by query",
  failureRate: "Failure rate by function",
  schedulerStatus: "Scheduler lag",
  functionConcurrency: "Functions by type",
  activeSubscriptions: "Active subscriptions",
  functionCalls: "Function calls by function",
  subscriptionInvalidations: "Subscription invalidations",
};

function seriesLabel(kind: Kind, key: string, seriesCount: number) {
  if (key === "_rest") {
    if (kind === "subscriptionInvalidations") return "Other";
    return `All${seriesCount > 1 ? " other" : ""} ${kind === "cacheHitRate" ? "queries" : "functions"}`;
  }
  return kind === "schedulerStatus" ? "Lag time" : key;
}

// Short labels for the legend and the chart tooltip; hovering one shows the
// full name.
function legendLabels(kind: Kind, keys: string[]) {
  if (
    kind !== "functionCalls" &&
    kind !== "failureRate" &&
    kind !== "cacheHitRate" &&
    kind !== "subscriptionInvalidations"
  ) {
    return new Map<string, ShortFunctionLabelInfo>();
  }
  const functions = keys
    .filter((key) => key !== "_rest")
    .flatMap((key): ShortLabelFunction[] => {
      if (kind === "subscriptionInvalidations") {
        const lastColon = key.lastIndexOf(":");
        if (lastColon === -1) return [];
        return [
          {
            key,
            displayName: displayName(key.substring(0, lastColon)),
            table: key.substring(lastColon + 1),
          },
        ];
      }
      return [shortLabelFunction(key)];
    });
  return shortFunctionLabels(functions);
}

export function ChartForFunctionRate({
  chartData,
  kind,
  stacked = false,
  label = LABEL_BY_KIND[kind],
}: {
  chartData: ChartData | undefined | null;
  kind: Kind;
  stacked?: boolean;
  /** The chart's accessible name, for kinds that several charts share. */
  label?: string;
}) {
  const deploys = useDeployMarkers();

  if (chartData === undefined) {
    return <MetricsChartSkeleton />;
  }
  if (chartData === null) {
    return (
      <div className="flex h-45 w-full items-center justify-center px-12 text-center text-sm text-content-secondary">
        {`Data will appear here as your ${kind === "cacheHitRate" ? "queries" : "functions"} are called.`}
      </div>
    );
  }
  const shortLabels = legendLabels(
    kind,
    chartData.lineKeys.map(({ key }) => key),
  );
  return (
    <MetricsLineChart
      label={label}
      data={chartData.data}
      series={chartData.lineKeys.map(({ key, name, color }) => ({
        key,
        color,
        label:
          kind === "activeSubscriptions"
            ? name
            : seriesLabel(kind, key, chartData.lineKeys.length),
        legendLabel: shortLabels.get(key)?.label,
        fullName: shortLabels.get(key)?.tip,
      }))}
      metricFormat={FORMAT_BY_KIND[kind]}
      showTotal={
        kind === "functionCalls" ||
        kind === "functionConcurrency" ||
        kind === "subscriptionInvalidations"
      }
      stacked={stacked}
      deploys={deploys}
    />
  );
}
