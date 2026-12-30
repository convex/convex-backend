import { HealthCard } from "@common/elements/HealthCard";
import { useTopKFunctionMetrics } from "@common/lib/appMetrics";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";
import { FunctionRateHeatmapView } from "@common/features/health/components/CategoricalHeatmap";
import type { ChartData } from "@common/lib/charts/types";
import {
  ChartViewMenu,
  useChartView,
} from "@common/features/health/components/ChartViewMenu";

type ViewMode = "heatmap" | "lineChart";

const VIEW_OPTIONS: { label: string; value: ViewMode }[] = [
  { label: "Heatmap", value: "heatmap" },
  { label: "Line chart", value: "lineChart" },
];

export function FailureRateCard({
  chartData,
}: {
  chartData: ChartData | null | undefined;
}) {
  return (
    <HealthCard
      title="Failure Rate"
      tip="The failure rate of all your running functions, bucketed by minute."
    >
      <ChartForFunctionRate chartData={chartData} kind="failureRate" />
    </HealthCard>
  );
}

export function FailureRate() {
  const [view, setView] = useChartView<ViewMode>("failure-rate", "lineChart");

  return (
    <HealthCard
      title="Failure Rate"
      tip="The failure rate of all running functions."
      action={
        <ChartViewMenu
          label="Failure rate display options"
          options={VIEW_OPTIONS}
          value={view}
          onChange={setView}
        />
      }
    >
      {view === "heatmap" ? (
        <FunctionRateHeatmapView metricKind="failurePercentage" />
      ) : (
        <LineChartView />
      )}
    </HealthCard>
  );
}

function LineChartView() {
  const chartData = useTopKFunctionMetrics("failurePercentage");
  return <ChartForFunctionRate chartData={chartData} kind="failureRate" />;
}
