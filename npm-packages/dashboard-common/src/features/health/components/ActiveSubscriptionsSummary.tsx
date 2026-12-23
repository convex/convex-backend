import { useId } from "react";
import { ResponsiveContainer, AreaChart, Area, YAxis } from "recharts";
import { Sheet } from "@ui/Sheet";
import { HelpTooltip } from "@ui/HelpTooltip";
import { cn } from "@ui/cn";
import { useActiveSubscriptions } from "@common/lib/appMetrics";
import { formatNumberCompact } from "@common/lib/format";

export function ActiveSubscriptionsSummary() {
  const activeSubscriptions = useActiveSubscriptions();
  return (
    <ActiveSubscriptionsCount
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
}: {
  count: number | undefined;
  history?: (number | null)[];
}) {
  const gradientId = useId();
  // The background chart only renders once every bucket in the last hour has a value.
  const fullHour =
    history !== undefined &&
    history.length > 0 &&
    history.every((value) => value !== null);
  return (
    <Sheet
      className={cn(
        "flex min-w-56 flex-col bg-transparent",
        count === undefined && "border-dashed",
      )}
      padding={false}
    >
      <div className="relative flex grow flex-col gap-2 overflow-hidden rounded-lg bg-background-secondary p-2 py-3 lg:px-4">
        {fullHour && (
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
        )}
        <div className="relative flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-content-primary">
            Active Subscriptions
          </span>
          <HelpTooltip>
            The number of WebSocket connections currently connected to this
            deployment.
          </HelpTooltip>
        </div>
        <div className="relative flex grow items-center justify-center">
          {count === undefined ? (
            <span className="max-w-56 text-center text-sm text-content-tertiary">
              Active subscription data is initializing and will appear here
              shortly.
            </span>
          ) : (
            <span className="text-5xl font-extrabold text-content-primary tabular-nums">
              {formatNumberCompact(count, 1)}
            </span>
          )}
        </div>
        {fullHour && (
          <div
            aria-hidden
            className="relative -mb-2 flex justify-between text-[10px] text-content-tertiary"
          >
            <span>1h ago</span>
            <span>now</span>
          </div>
        )}
      </div>
    </Sheet>
  );
}
