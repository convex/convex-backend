import { useId } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@ui/cn";
import { ChartTooltip } from "@common/elements/ChartTooltip";
import { quarterHourTicks, yTicks } from "@common/lib/charts/metricsAxes";
import type {
  MetricFormat,
  MetricsSeries,
} from "@common/lib/charts/metricFormats";
import { timeLabelForMinute } from "@common/lib/format";

export function MetricsChartSkeleton() {
  const blockClassName = "rounded-sm bg-background-tertiary";
  return (
    <div
      aria-busy="true"
      className="flex size-full min-h-52 animate-pulse flex-col gap-2 pt-2"
    >
      <div className="flex min-h-0 flex-1 flex-col justify-between">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-2">
            <div className={cn(blockClassName, "h-2 w-6")} />
            <div className="flex-1 border-t border-content-tertiary/20" />
          </div>
        ))}
      </div>
      <div className="flex justify-between pl-8">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={cn(blockClassName, "h-2 w-10")} />
        ))}
      </div>
    </div>
  );
}

/**
 * A per-minute line chart for deployment metrics.
 */
export function MetricsLineChart({
  data,
  series,
  metricFormat,
  syncId,
}: {
  data: object[];
  series: MetricsSeries[];
  metricFormat: MetricFormat;
  syncId?: string;
}) {
  // useId's ids contain characters that aren't valid in an SVG url(#id).
  const gradientId = `metrics-fill-${useId().replace(/[^\w-]/g, "")}`;

  const ticks = yTicks(
    data,
    series.map(({ key }) => key),
    metricFormat,
  );
  const xTicks = quarterHourTicks(data);
  const singleSeries = series.length === 1;
  const seriesByKey = new Map(series.map((s) => [s.key, s]));

  return (
    <div className="flex size-full min-h-52 flex-col">
      <div className="min-h-0 grow **:outline-none!">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            syncId={syncId}
            margin={{ top: 10, right: 4, bottom: 0, left: 4 }}
            className="text-content-secondary"
            style={{ fontSize: 11 }}
          >
            {singleSeries && (
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={series[0].color}
                    stopOpacity={0.2}
                  />
                  <stop
                    offset="100%"
                    stopColor={series[0].color}
                    stopOpacity={0}
                  />
                </linearGradient>
              </defs>
            )}
            <CartesianGrid
              className="stroke-content-tertiary/30"
              vertical={false}
              strokeWidth={1}
              syncWithTicks
            />
            <XAxis
              dataKey="time"
              axisLine={{ className: "stroke-content-tertiary/50" }}
              tickLine={{ className: "stroke-content-tertiary/50" }}
              tickSize={4}
              tickMargin={4}
              ticks={xTicks}
              interval={xTicks ? 0 : "preserveEnd"}
              minTickGap={xTicks ? 0 : 32}
              tick={{ fill: "currentColor" }}
            />
            <YAxis
              domain={[0, ticks[ticks.length - 1]]}
              ticks={ticks}
              interval={0}
              axisLine={{ className: "stroke-content-tertiary/50" }}
              tickSize={0}
              tickMargin={6}
              width="auto"
              tickFormatter={(value: number) => metricFormat.formatTick(value)}
              tick={{ fill: "currentColor" }}
            />
            <Tooltip
              isAnimationActive={false}
              // Each series' active dot marks the hovered minute.
              cursor={false}
              content={({ active, payload, label }) => (
                <ChartTooltip
                  active={active}
                  label={timeLabelForMinute(String(label))}
                  showLegend
                  payload={payload?.map((dataPoint) => ({
                    ...dataPoint,
                    formattedValue: (
                      <span className="flex flex-1 justify-between gap-3">
                        <span className="text-content-secondary">
                          {seriesByKey.get(String(dataPoint.dataKey))?.label}
                        </span>
                        <span>
                          {metricFormat.formatValue(Number(dataPoint.value))}
                        </span>
                      </span>
                    ),
                  }))}
                />
              )}
            />
            {series.map(({ key, color }) => (
              <Area
                key={key}
                type="linear"
                fill={singleSeries ? `url(#${gradientId})` : "none"}
                fillOpacity={1}
                dataKey={key}
                isAnimationActive={false}
                stroke={color}
                strokeWidth={1.5}
                dot={false}
                activeDot={{
                  r: 3,
                  fill: color,
                  strokeWidth: 1.5,
                  className: "stroke-background-secondary",
                }}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
