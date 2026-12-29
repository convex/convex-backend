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
  functionIdentifierFromValue,
  functionIdentifierValue,
} from "@common/lib/functions/generateFileTree";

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

// The function's full name when `seriesLabel` truncates it or hides its
// component path behind an icon.
function seriesFullName(kind: Kind, key: string) {
  if (key === "_rest") return undefined;
  let value = key;
  if (kind === "subscriptionInvalidations") {
    const lastColon = key.lastIndexOf(":");
    if (lastColon === -1) return undefined;
    value = functionIdentifierValue(key.substring(0, lastColon));
  } else if (
    kind !== "functionCalls" &&
    kind !== "failureRate" &&
    kind !== "cacheHitRate"
  ) {
    return undefined;
  }
  const { identifier, componentPath } = functionIdentifierFromValue(value);
  const name = displayName(identifier);
  if (componentPath) return `${componentPath}/${name}`;
  return name.length > LABEL_MAX_CHARS ? name : undefined;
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
        fullName: seriesFullName(kind, key),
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
