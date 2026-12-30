import { HealthCard } from "@common/elements/HealthCard";
import { useFunctionCallCountTopK } from "@common/lib/appMetrics";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";
import {
  ChartViewMenu,
  STACKABLE_VIEW_OPTIONS,
  type StackableView,
  useChartView,
} from "@common/features/health/components/ChartViewMenu";

export function FunctionCalls() {
  const chartData = useFunctionCallCountTopK(5);
  const [view, setView] = useChartView<StackableView>(
    "function-calls",
    "lineChart",
  );

  return (
    <HealthCard
      title="Function Calls"
      tip="The most frequently called functions in this deployment, bucketed by minute."
      action={
        <ChartViewMenu
          label="Function calls display options"
          options={STACKABLE_VIEW_OPTIONS}
          value={view}
          onChange={setView}
        />
      }
    >
      <ChartForFunctionRate
        chartData={chartData}
        kind="functionCalls"
        stacked={view === "stackedArea"}
      />
    </HealthCard>
  );
}
