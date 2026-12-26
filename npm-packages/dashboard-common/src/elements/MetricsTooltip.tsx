import React from "react";
import { createPortal } from "react-dom";
import { usePlotArea } from "recharts";
import { useMeasure } from "react-use";
import {
  ChartTooltipFrame,
  ChartTooltipSwatch,
} from "@common/elements/ChartTooltip";
import type {
  MetricFormat,
  MetricsSeries,
} from "@common/lib/charts/metricFormats";
import { timeLabelForMinute } from "@common/lib/format";

const TOOLTIP_GAP = 8;
const VIEWPORT_PADDING = 8;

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
}: {
  active?: boolean;
  payload?: readonly { dataKey?: unknown; value?: unknown }[];
  label?: unknown;
  coordinate?: { x: number; y: number };
  count: number;
  chartRef: React.RefObject<HTMLDivElement | null>;
  series: MetricsSeries[];
  hidden: ReadonlySet<string>;
  metricFormat: MetricFormat;
  pointerInside: boolean;
  focused: boolean;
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

  const seriesByKey = new Map(series.map((s) => [s.key, s]));
  const rows = payload
    .flatMap(({ dataKey, value }) => {
      const s = seriesByKey.get(String(dataKey));
      return s && !hidden.has(s.key) && typeof value === "number"
        ? [{ ...s, value }]
        : [];
    })
    .sort((a, b) => b.value - a.value);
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
  // Keyboard focus has no pointer, so the tooltip aligns with the plot's top.
  const anchorY = pointerInside
    ? rect.top + (coordinate?.y ?? plotArea.y) - height / 2
    : rect.top + plotArea.y;
  const tooltipTop = Math.max(
    VIEWPORT_PADDING,
    Math.min(anchorY, window.innerHeight - VIEWPORT_PADDING - height),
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
        </ChartTooltipFrame>
      </div>
    </div>,
    document.body,
  );
}
