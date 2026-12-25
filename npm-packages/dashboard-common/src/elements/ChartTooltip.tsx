import React from "react";

export function ChartTooltipFrame({
  header,
  children,
}: {
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex max-w-80 min-w-44 flex-col rounded-md border bg-background-secondary px-3 py-2 text-xs text-content-primary shadow-md">
      <div className="mb-1 font-semibold tabular-nums">{header}</div>
      {children}
    </div>
  );
}

export function ChartTooltipSwatch({ color }: { color?: string }) {
  return (
    <svg className="size-2 shrink-0" viewBox="0 0 10 10" aria-hidden>
      <circle cx="5" cy="5" r="5" style={{ fill: color }} />
    </svg>
  );
}

export function ChartTooltip({
  active,
  payload,
  label,
  showLegend = false,
  extraContent,
}: {
  active?: boolean;
  label: string;
  payload?: readonly any[];
  extraContent?: React.ReactNode;
  showLegend?: boolean;
}) {
  if (active && payload && payload.length) {
    return (
      <ChartTooltipFrame header={label}>
        {payload.map((dataPoint) => (
          <div
            key={dataPoint.name}
            className="flex items-center gap-2 py-0.5 tabular-nums"
          >
            {showLegend && (
              <ChartTooltipSwatch
                color={dataPoint.stroke || dataPoint.fill || undefined}
              />
            )}

            {dataPoint.formattedValue ? (
              dataPoint.formattedValue
            ) : (
              <span className="flex-1 text-right">
                {`${new Intl.NumberFormat("en-us").format(dataPoint.value)}${
                  dataPoint.name
                }`}
              </span>
            )}
          </div>
        ))}
        {extraContent}
      </ChartTooltipFrame>
    );
  }

  return null;
}
