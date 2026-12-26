import React from "react";
import { cn } from "@ui/cn";
import type { MetricsSeries } from "@common/lib/charts/metricFormats";

export function MetricsLegend({
  series,
  hidden,
  legendHover,
  onHover,
  onToggle,
}: {
  series: MetricsSeries[];
  hidden: ReadonlySet<string>;
  legendHover: string | null;
  onHover: (key: string | null) => void;
  onToggle: (key: string) => void;
}) {
  return (
    <div
      className="-mx-1 flex min-w-0 flex-wrap items-center gap-1 pt-2 text-xs"
      onMouseLeave={() => onHover(null)}
    >
      {series.map(({ key, color, label }) => {
        const isHidden = hidden.has(key);
        return (
          <LegendItem
            key={key}
            color={color}
            label={label}
            isHidden={isHidden}
            isHovered={legendHover === key}
            onMouseEnter={() => onHover(isHidden ? null : key)}
            onFocus={() => onHover(isHidden ? null : key)}
            onBlur={() => onHover(null)}
            onClick={() => {
              onToggle(key);
              onHover(isHidden ? key : null);
            }}
          />
        );
      })}
    </div>
  );
}

function LegendItem({
  color,
  label,
  isHidden = false,
  isHovered = false,
  className,
  ...props
}: {
  color: string;
  label: React.ReactNode;
  isHidden?: boolean;
  isHovered?: boolean;
  className?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "color">) {
  return (
    // eslint-disable-next-line react/forbid-elements -- Legend toggles need aria-pressed and focus/hover handlers, which @ui/Button doesn't pass through.
    <button
      type="button"
      aria-pressed={!isHidden}
      className={cn(
        "flex h-5 max-w-48 items-center gap-1.5 rounded-sm px-1 whitespace-nowrap transition-colors select-none focus-visible:ring-1 focus-visible:ring-border-selected focus-visible:ring-inset",
        isHidden
          ? "text-content-tertiary"
          : "text-content-secondary hover:text-content-primary",
        isHovered && "text-content-primary",
        className,
      )}
      {...props}
    >
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          isHidden && "border border-current",
        )}
        style={isHidden ? undefined : { backgroundColor: color }}
      />
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}
