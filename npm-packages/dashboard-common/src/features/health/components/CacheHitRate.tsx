import { HealthCard } from "@common/elements/HealthCard";
import { useTopKFunctionMetrics } from "@common/lib/appMetrics";
import { FunctionRateHeatmapView } from "@common/features/health/components/CategoricalHeatmap";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";
import {
  ChartViewMenu,
  useChartView,
} from "@common/features/health/components/ChartViewMenu";

type ViewMode = "heatmap" | "lineChart";

const VIEW_OPTIONS: { label: string; value: ViewMode }[] = [
  { label: "Heatmap", value: "heatmap" },
  { label: "Line chart", value: "lineChart" },
];

export function CacheHitRate() {
  const [view, setView] = useChartView<ViewMode>("cache-hit-rate", "heatmap");

  return (
    <HealthCard
      title="Cache Hit Rate"
      tip="The cache hit rate of all query functions."
      action={
        <ChartViewMenu
          label="Cache hit rate display options"
          options={VIEW_OPTIONS}
          value={view}
          onChange={setView}
        />
      }
    >
      {view === "heatmap" ? (
        <FunctionRateHeatmapView metricKind="cacheHitPercentage" />
      ) : (
        <LineChartView />
      )}
    </HealthCard>
  );
}

function LineChartView() {
  const chartData = useTopKFunctionMetrics("cacheHitPercentage", 3, 60);
  return <ChartForFunctionRate chartData={chartData} kind="cacheHitRate" />;
}
