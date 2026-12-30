import { useId } from "react";
import { ResponsiveContainer, AreaChart, Area, YAxis } from "recharts";
import { cn } from "@ui/cn";
import { useActiveSubscriptions } from "@common/lib/appMetrics";
import { SummaryCard } from "@common/features/health/components/SummaryCard";
import { useScrollToHealthSection } from "@common/features/health/sections";

export const ACTIVE_SUBSCRIPTIONS_CHART_ID = "health-active-subscriptions";

export function ActiveSubscriptionsSummary() {
  const activeSubscriptions = useActiveSubscriptions();
  const scrollToChart = useScrollToHealthSection(
    "concurrency",
    ACTIVE_SUBSCRIPTIONS_CHART_ID,
  );
  return (
    <ActiveSubscriptionsCount
      onClick={scrollToChart}
      count={activeSubscriptions?.current}
      history={activeSubscriptions?.chartData.data.map(
        (d) => (d as { subscriptions: number | null }).subscriptions,
      )}
    />
  );
}

export function ActiveSubscriptionsCount({
  count,
  history,
  onClick,
}: {
  count: number | undefined;
  history?: (number | null)[];
  onClick?: () => void;
}) {
  const gradientId = useId();
  // The background chart only renders once every bucket in the last hour has a value.
  const fullHour =
    history !== undefined &&
    history.length > 0 &&
    history.every((value) => value !== null);
  return (
    <SummaryCard
      title="Active Subscriptions"
      tip="The number of WebSocket connections currently connected to this deployment."
      count={count}
      actionLabel="Show the Active Subscriptions chart"
      onClick={onClick}
      background={
        fullHour && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 top-1/3 opacity-40"
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                accessibilityLayer={false}
                data={history.map((subscriptions) => ({ subscriptions }))}
                margin={{ top: 2, right: 0, bottom: 8, left: 0 }}
              >
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor="var(--chart-line-1)"
                      stopOpacity={0.6}
                    />
                    <stop
                      offset="100%"
                      stopColor="var(--chart-line-1)"
                      stopOpacity={0}
                    />
                  </linearGradient>
                </defs>
                <YAxis hide domain={["dataMin", "dataMax"]} />
                <Area
                  type="monotone"
                  dataKey="subscriptions"
                  stroke="var(--chart-line-1)"
                  strokeWidth={2}
                  fill={`url(#${gradientId})`}
                  dot={false}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )
      }
      footer={
        <div
          aria-hidden
          className={cn(
            "relative -mb-1 flex justify-between text-[10px] text-content-tertiary lg:@max-[72rem]:mb-0",
            !fullHour && "invisible",
          )}
        >
          <span>1h ago</span>
          <span>now</span>
        </div>
      }
    />
  );
}
