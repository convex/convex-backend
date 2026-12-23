import { HealthCard } from "@common/elements/HealthCard";
import { useActiveSubscriptions } from "@common/lib/appMetrics";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";

export function ActiveSubscriptions() {
  const activeSubscriptions = useActiveSubscriptions();

  return (
    <HealthCard
      title="Active Subscriptions (WebSockets)"
      tip="The maximum number of clients with an open WebSocket subscription in a given minute. This includes the Convex Dashboard."
    >
      <ChartForFunctionRate
        chartData={activeSubscriptions?.chartData}
        kind="activeSubscriptions"
      />
    </HealthCard>
  );
}
