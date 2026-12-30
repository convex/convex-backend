import type { ReactNode } from "react";
import { formatNumberCompact } from "@common/lib/format";

export type MetricsSeries = {
  key: string;
  color: string;
  label: ReactNode;
  /** A shorter label for the legend, which has less room than the tooltip. */
  legendLabel?: ReactNode;
  /** The full name, shown beside the legend's overflow menu, when the legend label shortens it. */
  fullName?: string;
};

export type MetricFormat = {
  /** Full-precision value, with its unit, for the tooltip. */
  formatValue: (value: number) => string;
  formatTick: (value: number) => string;
  /** Ticks to use regardless of the data, such as 0–100 for a percentage. */
  fixedTicks?: number[];
  wholeSteps?: boolean;
  /** The y-axis extends to at least this value, so a flat line at 0 sits at the bottom. */
  minTop?: number;
  /** Ticks never extend past this value. */
  maxTop?: number;
};

const COUNT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const SMALL_COUNT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});
const DECIMAL_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

// Per-minute counts are derived from per-second rates, so they can be
// fractional. Values under 10 keep a decimal so a minute with a single error
// doesn't round to 0.
function formatCount(value: number) {
  return (value < 10 ? SMALL_COUNT_FORMAT : COUNT_FORMAT).format(value);
}

export const metricFormats = {
  count: {
    formatValue: formatCount,
    formatTick: (value) => formatNumberCompact(value),
    wholeSteps: true,
  },
  percent: {
    formatValue: (value) => `${DECIMAL_FORMAT.format(value)}%`,
    formatTick: (value) => `${value}%`,
    minTop: 1,
    maxTop: 100,
  },
  fullPercent: {
    formatValue: (value) => `${DECIMAL_FORMAT.format(value)}%`,
    formatTick: (value) => `${value}%`,
    fixedTicks: [0, 25, 50, 75, 100],
  },
  milliseconds: {
    formatValue: (value) => `${DECIMAL_FORMAT.format(value)} ms`,
    formatTick: (value) => (value >= 1000 ? `${value / 1000}s` : `${value}ms`),
    minTop: 1,
  },
  minutes: {
    formatValue: (value) => `${SMALL_COUNT_FORMAT.format(value)} min`,
    formatTick: (value) => `${value}m`,
    wholeSteps: true,
    minTop: 1,
  },
} satisfies Record<string, MetricFormat>;
