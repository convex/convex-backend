import { ChartData } from "@common/lib/charts/types";
import { useDeployMarkers } from "@common/lib/charts/useDeployMarkers";
import { FunctionNameOption } from "@common/elements/FunctionNameOption";
import {
  MetricsChartSkeleton,
  MetricsLineChart,
} from "@common/elements/MetricsLineChart";
import {
  type MetricFormat,
  metricFormats,
} from "@common/lib/charts/metricFormats";
import {
  displayName,
  functionIdentifierValue,
} from "@common/lib/functions/generateFileTree";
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

const LABEL_MAX_CHARS = 24;

function SubscriptionInvalidationLabel({ dataKey }: { dataKey: string }) {
  // Keys are either "mutation:table" (health page) or just "table" (function page).
  const lastColon = dataKey.lastIndexOf(":");
  if (lastColon === -1) {
    return <span>{dataKey}</span>;
  }
  const mutation = dataKey.substring(0, lastColon);
  const table = dataKey.substring(lastColon + 1);
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 truncate">
        <FunctionNameOption
          maxChars={LABEL_MAX_CHARS}
          oneLine
          label={functionIdentifierValue(mutation)}
        />
      </span>
      <span className="shrink-0 text-content-tertiary">→</span>
      <span className="min-w-12 shrink-3 truncate">{table}</span>
    </span>
  );
}

function seriesLabel(kind: Kind, key: string, seriesCount: number) {
  if (key === "_rest") {
    if (kind === "subscriptionInvalidations") return "Other";
    return `All${seriesCount > 1 ? " other" : ""} ${kind === "cacheHitRate" ? "queries" : "functions"}`;
  }
  switch (kind) {
    case "schedulerStatus":
      return "Lag time";
    case "functionConcurrency":
      return key;
    case "subscriptionInvalidations":
      return <SubscriptionInvalidationLabel dataKey={key} />;
    default:
      return (
        <FunctionNameOption maxChars={LABEL_MAX_CHARS} oneLine label={key} />
      );
  }
}

// Short legend labels; the tooltip and the label's hover keep the full name.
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
}: {
  chartData: ChartData | undefined | null;
  kind: Kind;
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
      deploys={deploys}
    />
  );
}
