import { HealthCard } from "@common/elements/HealthCard";
import { useSubscriptionInvalidationsTopK } from "@common/lib/appMetrics";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";
import {
  ChartViewMenu,
  STACKABLE_VIEW_OPTIONS,
  type StackableView,
  useChartView,
} from "@common/features/health/components/ChartViewMenu";

export function SubscriptionInvalidations() {
  const chartData = useSubscriptionInvalidationsTopK(3);
  const [view, setView] = useChartView<StackableView>(
    "subscription-invalidations",
    "lineChart",
  );

  return (
    <HealthCard
      title="Subscription Cache Invalidations"
      tip="When a mutation writes data to a table, any query subscribed to the same data in the table will be invalidated. This chart identifies the mutation and table pairs the caused the most queries to be re-run."
      action={
        <ChartViewMenu
          label="Subscription cache invalidations display options"
          options={STACKABLE_VIEW_OPTIONS}
          value={view}
          onChange={setView}
        />
      }
    >
      <ChartForFunctionRate
        chartData={chartData}
        kind="subscriptionInvalidations"
        stacked={view === "stackedArea"}
      />
    </HealthCard>
  );
}
