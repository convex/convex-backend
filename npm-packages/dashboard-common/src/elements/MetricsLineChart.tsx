import { useId, useRef, useState } from "react";
import { useEvent } from "react-use";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@ui/cn";
import { MetricsLegend } from "@common/elements/MetricsLegend";
import { MetricsTooltip } from "@common/elements/MetricsTooltip";
import { legendClick } from "@common/lib/charts/legendSelection";
import { quarterHourTicks, yTicks } from "@common/lib/charts/metricsAxes";
import type { DeployMarker } from "@common/lib/charts/useDeployMarkers";
import type {
  MetricFormat,
  MetricsSeries,
} from "@common/lib/charts/metricFormats";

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
 * A per-minute line chart for deployment metrics. Clicking a legend item
 * isolates its series (shift-click to combine) and hovering highlights it.
 * Deploys are marked on the x-axis.
 */
export function MetricsLineChart({
  label,
  data,
  series,
  metricFormat,
  showTotal = false,
  stacked = false,
  deploys,
  syncId,
}: {
  /** The chart's accessible name. */
  label: string;
  data: object[];
  series: MetricsSeries[];
  metricFormat: MetricFormat;
  /** Adds a total row to the tooltip, for metrics where values add up. */
  showTotal?: boolean;
  /** Stacks the series as filled areas, for metrics where values add up. */
  stacked?: boolean;
  deploys?: DeployMarker[];
  syncId?: string;
}) {
  // useId's ids contain characters that aren't valid in an SVG url(#id).
  const gradientId = `metrics-fill-${useId().replace(/[^\w-]/g, "")}`;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [legendHover, setLegendHover] = useState<string | null>(null);
  const [pointerInside, setPointerInside] = useState(false);
  // Recharts keeps a keyboard-selected point active after focus leaves the
  // chart, so the chart remounts on blur to clear it.
  const [chartKey, setChartKey] = useState(0);
  const [focused, setFocused] = useState(false);
  const chartRef = useRef<HTMLDivElement>(null);
  // Escape hides the tooltip until the pointer moves or a key moves the
  // chart's keyboard selection.
  const [dismissed, setDismissed] = useState(false);
  useEvent("keydown", (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setDismissed(true);
    } else if (
      event.target instanceof Node &&
      chartRef.current?.contains(event.target)
    ) {
      setDismissed(false);
    }
  });

  const visibleKeys = series
    .map(({ key }) => key)
    .filter((key) => !hidden.has(key));
  const ticks = yTicks(data, visibleKeys, metricFormat, stacked);
  const deployTimes = [...new Set(deploys?.map(({ time }) => time))];
  const xTicks = quarterHourTicks(data);
  const singleSeries = series.length === 1;

  const onLegendClick = (key: string, additive: boolean) =>
    setHidden((prev) =>
      legendClick(
        series.map((s) => s.key),
        prev,
        key,
        additive,
      ),
    );

  return (
    <div className="flex size-full min-h-52 flex-col">
      <div
        ref={chartRef}
        // Recharts makes the chart focusable for arrow-key navigation. The
        // ring shows only for keyboard focus, not on click.
        className="min-h-0 grow rounded-sm **:outline-none! has-[.recharts-surface:focus-visible]:ring-1 has-[.recharts-surface:focus-visible]:ring-border-selected has-[.recharts-surface:focus-visible]:ring-inset"
        // The tooltip, and the full-name tooltips inside it, render in
        // portals, but their events still bubble through the chart; stopping
        // them keeps the hovered minute and pointer position fixed while the
        // pointer is over them.
        onMouseMoveCapture={(event) => {
          if (
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            event.stopPropagation();
          }
        }}
        onPointerEnter={() => setPointerInside(true)}
        onPointerLeave={() => setPointerInside(false)}
        onMouseMove={() => setDismissed(false)}
        onFocus={() => {
          setDismissed(false);
          setFocused(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocused(false);
            setChartKey((key) => key + 1);
          }
        }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            key={chartKey}
            aria-label={label}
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
            {deployTimes.map((time) => (
              <ReferenceLine
                key={time}
                x={time}
                stroke="var(--brand-yellow)"
                strokeOpacity={0.7}
                strokeDasharray="2 3"
                label={<DeployFlag />}
              />
            ))}
            <Tooltip
              isAnimationActive={false}
              cursor={{
                className: "stroke-content-secondary",
                strokeDasharray: "3 3",
                strokeWidth: 1,
              }}
              content={
                <MetricsTooltip
                  count={data.length}
                  chartRef={chartRef}
                  series={series}
                  hidden={hidden}
                  legendHover={legendHover}
                  onHoverSeries={setLegendHover}
                  metricFormat={metricFormat}
                  showTotal={showTotal}
                  stacked={stacked}
                  pointerInside={pointerInside}
                  focused={focused}
                  dismissed={dismissed}
                  deploys={deploys}
                />
              }
            />
            {series.map(({ key, color }) => {
              const dimmed = legendHover !== null && legendHover !== key;
              return (
                <Area
                  key={key}
                  type="linear"
                  stackId={stacked ? "stack" : undefined}
                  fill={
                    singleSeries
                      ? `url(#${gradientId})`
                      : stacked
                        ? color
                        : "none"
                  }
                  fillOpacity={singleSeries ? 1 : dimmed ? 0.05 : 0.25}
                  dataKey={key}
                  hide={hidden.has(key)}
                  isAnimationActive={false}
                  stroke={color}
                  strokeWidth={legendHover === key ? 2 : 1.5}
                  strokeOpacity={dimmed ? 0.15 : 1}
                  dot={false}
                  activeDot={
                    dimmed
                      ? false
                      : {
                          r: 3,
                          fill: color,
                          strokeWidth: 1.5,
                          className: "stroke-background-secondary",
                        }
                  }
                />
              );
            })}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {singleSeries ? (
        <div aria-hidden className="box-content h-5 shrink-0 pt-2" />
      ) : (
        <MetricsLegend
          series={series}
          hidden={hidden}
          legendHover={legendHover}
          onHover={setLegendHover}
          onClick={onLegendClick}
        />
      )}
    </div>
  );
}

function DeployFlag({ viewBox }: { viewBox?: { x: number; y: number } }) {
  if (!viewBox) return null;
  const { x, y } = viewBox;
  return (
    <path
      d={`M${x - 4} ${y - 8}h8l-4 6z`}
      fill="var(--brand-yellow)"
      strokeLinejoin="round"
    />
  );
}
