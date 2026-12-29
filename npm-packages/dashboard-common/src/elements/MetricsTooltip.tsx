import React from "react";
import { createPortal } from "react-dom";
import { usePlotArea } from "recharts";
import { useMeasure } from "react-use";
import { format } from "date-fns";
import { Loading } from "@ui/Loading";
import {
  ChartTooltipFrame,
  ChartTooltipSwatch,
} from "@common/elements/ChartTooltip";
import type {
  MetricFormat,
  MetricsSeries,
} from "@common/lib/charts/metricFormats";
import type {
  Deployer,
  DeployMarker,
} from "@common/lib/charts/useDeployMarkers";
import { timeLabelForMinute } from "@common/lib/format";

const TOOLTIP_GAP = 8;
const VIEWPORT_PADDING = 8;
// Height above the x-axis that the tooltip leaves clear, in px, so the pointer
// can move under it to the next minutes.
const TOOLTIP_CLEAR_LANE = 40;
const MAX_DEPLOYS_IN_TOOLTIP = 3;

export function MetricsTooltip({
  active,
  payload,
  label,
  coordinate,
  count,
  chartRef,
  series,
  hidden,
  metricFormat,
  pointerInside,
  focused,
  showTotal,
  deploys,
}: {
  active?: boolean;
  payload?: readonly { dataKey?: unknown; value?: unknown }[];
  label?: unknown;
  coordinate?: { x: number };
  count: number;
  chartRef: React.RefObject<HTMLDivElement | null>;
  series: MetricsSeries[];
  hidden: ReadonlySet<string>;
  metricFormat: MetricFormat;
  pointerInside: boolean;
  focused: boolean;
  showTotal: boolean;
  deploys?: DeployMarker[];
}) {
  const [tooltipRef, { width, height }] = useMeasure<HTMLDivElement>();
  const plotArea = usePlotArea();
  const rect = chartRef.current?.getBoundingClientRect();
  const coordinateX = coordinate?.x;
  if (
    !(pointerInside || focused) ||
    !active ||
    !payload?.length ||
    coordinateX === undefined ||
    !rect ||
    !plotArea
  ) {
    return null;
  }

  const minuteDeploys = deploys?.filter(({ time }) => time === label);
  const valueByKey = new Map(
    payload.map(({ dataKey, value }) => [String(dataKey), value]),
  );
  const rows = series.flatMap((s) => {
    const value = valueByKey.get(s.key);
    return !hidden.has(s.key) && typeof value === "number"
      ? [{ ...s, value }]
      : [];
  });
  if (rows.length === 0) return null;

  const halfColumn = plotArea.width / Math.max(1, count - 1) / 2;
  const columnCenter = rect.left + coordinateX;
  let left = columnCenter + halfColumn + TOOLTIP_GAP;
  if (left + width > window.innerWidth - VIEWPORT_PADDING) {
    left = Math.max(
      VIEWPORT_PADDING,
      columnCenter - halfColumn - TOOLTIP_GAP - width,
    );
  }
  // Aligned with the plot's top, or higher for a tall tooltip, so it doesn't
  // move with the pointer.
  const plotTop = rect.top + plotArea.y;
  const tooltipTop = Math.max(
    VIEWPORT_PADDING,
    Math.min(
      plotTop,
      plotTop + plotArea.height - TOOLTIP_CLEAR_LANE - height,
      window.innerHeight - VIEWPORT_PADDING - height,
    ),
  );

  return createPortal(
    <div
      style={{
        position: "fixed",
        left,
        top: tooltipTop,
        zIndex: 30,
        pointerEvents: "none",
        visibility: width > 0 ? "visible" : "hidden",
      }}
    >
      <div ref={tooltipRef}>
        <ChartTooltipFrame header={timeLabelForMinute(String(label))}>
          <div className="-mx-1.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2">
            {rows.map((row) => (
              <div
                key={row.key}
                className="col-span-3 grid grid-cols-subgrid items-center rounded-sm px-1.5 py-0.5"
              >
                <ChartTooltipSwatch color={row.color} />
                <span className="truncate text-content-secondary">
                  {row.label}
                </span>
                <span className="text-right font-medium tabular-nums">
                  {metricFormat.formatValue(row.value)}
                </span>
              </div>
            ))}
          </div>
          {showTotal && rows.length > 1 && (
            <div className="mt-1 flex justify-between gap-2 border-t pt-1 font-semibold">
              <span>Total</span>
              <span className="tabular-nums">
                {metricFormat.formatValue(
                  rows.reduce((sum, { value }) => sum + value, 0),
                )}
              </span>
            </div>
          )}
          {minuteDeploys && minuteDeploys.length > 0 && (
            <div className="mt-1 flex flex-col gap-0.5 border-t pt-1">
              {minuteDeploys.slice(0, MAX_DEPLOYS_IN_TOOLTIP).map((deploy) => (
                <div
                  key={deploy.timestamp}
                  className="flex min-w-0 items-center gap-2"
                >
                  <svg
                    className="size-2 shrink-0"
                    viewBox="0 0 8 6"
                    aria-hidden
                  >
                    <path d="M0 0h8l-4 6z" fill="var(--brand-yellow)" />
                  </svg>
                  <span className="truncate">
                    Deployed at{" "}
                    {format(new Date(deploy.timestamp), "h:mm:ss a")}
                    <span className="text-content-secondary"> by </span>
                    {deploy.deployer.kind !== "loading" && (
                      <span className="text-content-secondary">
                        {deployerLabel(deploy.deployer)}
                      </span>
                    )}
                  </span>
                  {deploy.deployer.kind === "loading" && (
                    <Loading
                      fullHeight={false}
                      className="h-3 w-24 shrink-0 bg-background-tertiary"
                    />
                  )}
                </div>
              ))}
              {minuteDeploys.length > MAX_DEPLOYS_IN_TOOLTIP && (
                <span className="text-content-secondary">
                  and {minuteDeploys.length - MAX_DEPLOYS_IN_TOOLTIP} more
                </span>
              )}
            </div>
          )}
        </ChartTooltipFrame>
      </div>
    </div>,
    document.body,
  );
}

function deployerLabel(deployer: Exclude<Deployer, { kind: "loading" }>) {
  switch (deployer.kind) {
    case "member":
      return deployer.name;
    case "removedMember":
      return "a removed member";
    case "deployKey":
      return "a deploy key";
    case "convex":
      return "Convex";
  }
}
