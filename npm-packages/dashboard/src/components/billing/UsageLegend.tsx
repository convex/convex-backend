import { ReactNode, useEffect, useRef } from "react";
import { cn } from "@ui/cn";
import { useScrollFadeMask } from "@common/lib/useScrollFadeMask";
import { QuantityType, formatQuantity } from "./lib/formatQuantity";

// Shared with the chart tooltip so both stripe the same way. Striping is for
// data-driven series (projects, tables, functions, models), whose lists can be
// long; fixed category sets stay unstriped.
export const USAGE_LEGEND_STRIPE_CLASS_NAME = "even:bg-background-primary/60";

/**
 * The list under a usage chart: a header row, then one striped row per
 * series. It spans the card's full width (cancelling the section's `px-4`)
 * and scrolls past a capped height so the chart above stays on screen.
 */
export function UsageLegend({
  nameHeader,
  valueHeader,
  showShare,
  showAction = false,
  rowCount,
  scrollToEndKey,
  children,
}: {
  nameHeader: string;
  valueHeader: string;
  showShare: boolean;
  showAction?: boolean;
  /** Re-measures the scroll fade when the number of rows changes. */
  rowCount: number;
  /** Scrolls the list to its end when this changes, e.g. after Show more. */
  scrollToEndKey?: number;
  children: ReactNode;
}) {
  const { ref, style } = useScrollFadeMask<HTMLDivElement>(rowCount);
  const lastScrollToEndKey = useRef(scrollToEndKey);
  useEffect(() => {
    if (scrollToEndKey === lastScrollToEndKey.current) {
      return;
    }
    lastScrollToEndKey.current = scrollToEndKey;
    const el = ref.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [scrollToEndKey, ref]);
  return (
    <div className="-mx-4 flex flex-col">
      {/* The header reserves the same scrollbar gutter as the rows so the
          value columns line up. */}
      <div className="flex scrollbar-gutter-stable items-center justify-between gap-4 overflow-y-hidden border-y px-6 py-2 text-xs font-medium text-content-secondary">
        <span>{nameHeader}</span>
        <span className="flex shrink-0 items-center gap-8">
          <span className="text-right">{valueHeader}</span>
          {showShare && <span className="w-20 text-right">% of total</span>}
          {showAction && <span className="w-6" />}
        </span>
      </div>
      <div
        ref={ref}
        style={style}
        className="scrollbar flex max-h-[max(10rem,calc(100dvh-40rem))] scrollbar-gutter-stable flex-col overflow-y-auto"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- https://dequeuniversity.com/rules/axe/4.11/scrollable-region-focusable?application=axeAPI
        tabIndex={0}
      >
        {children}
      </div>
    </div>
  );
}

export function UsageLegendRow({
  color,
  label,
  value,
  quantityType,
  percentage,
  action,
  striped,
}: {
  /** A `fill-*` chart color class. */
  color: string;
  label: ReactNode;
  value: number;
  quantityType: QuantityType;
  /** Omitted when the legend has a single row. */
  percentage?: number;
  action?: ReactNode;
  striped: boolean;
}) {
  return (
    <div
      className={cn(
        "group relative flex items-center justify-between gap-4 px-6 py-2 text-sm focus-within:bg-background-tertiary/50 hover:bg-background-tertiary/50",
        striped && USAGE_LEGEND_STRIPE_CLASS_NAME,
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          className="size-2.5 shrink-0 rounded-full"
          style={{
            backgroundColor: `var(--color-${color.replace("fill-", "")})`,
          }}
        />
        <span className="min-w-0 truncate">{label}</span>
      </span>
      <span className="flex shrink-0 items-center gap-8 tabular-nums">
        <span>{formatQuantity(value, quantityType)}</span>
        {percentage !== undefined && (
          <span className="w-20 text-right opacity-70">
            {percentage.toFixed(1)}%
          </span>
        )}
        {action !== undefined && (
          <span className="flex w-6 justify-end">{action}</span>
        )}
      </span>
    </div>
  );
}

/** The legend's value column header: the selected day, or the whole period. */
export function usageLegendValueHeader(
  selectedDate: number | null,
  isGauge: boolean,
) {
  if (selectedDate !== null) {
    return new Date(selectedDate).toLocaleDateString("en-us", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  }
  return isGauge ? "Latest" : "Total";
}
