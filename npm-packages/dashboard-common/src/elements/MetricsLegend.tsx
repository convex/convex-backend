import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "@radix-ui/react-icons";
import { Popover } from "@ui/Popover";
import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";
import type { MetricsSeries } from "@common/lib/charts/metricFormats";
import { countThatFit, LEGEND_GAP } from "@common/lib/charts/legendFit";

/**
 * A one-line legend: items that don't fit move into a "+N" menu, so every
 * chart's legend has the same height and plots in a row line up.
 */
export function MetricsLegend({
  series,
  hidden,
  legendHover,
  onHover,
  onClick,
}: {
  series: MetricsSeries[];
  hidden: ReadonlySet<string>;
  legendHover: string | null;
  onHover: (key: string | null) => void;
  /** `additive` is true for a shift-click. */
  onClick: (key: string, additive: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fitCount, setFitCount] = useState(series.length);
  const seriesKeys = series.map(({ key }) => key).join("\n");

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const update = () => {
      const widths = [...measure.querySelectorAll("[data-legend-item]")].map(
        (el) => (el as HTMLElement).offsetWidth,
      );
      const moreWidth =
        (measure.querySelector("[data-legend-more]") as HTMLElement | null)
          ?.offsetWidth ?? 0;
      setFitCount(
        countThatFit(widths, container.clientWidth, moreWidth + LEGEND_GAP),
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [seriesKeys]);

  const shown = series.slice(0, fitCount);
  const overflow = series.slice(fitCount);

  const itemProps = (key: string) => {
    const isHidden = hidden.has(key);
    return {
      isHidden,
      isHovered: legendHover === key,
      onMouseEnter: () => onHover(isHidden ? null : key),
      onFocus: () => onHover(isHidden ? null : key),
      onBlur: () => onHover(null),
      onClick: (event: React.MouseEvent) => {
        onClick(key, event.shiftKey);
        onHover(event.shiftKey && !isHidden ? null : key);
      },
    };
  };

  return (
    <div className="relative w-full min-w-0 pt-2 text-xs contain-inline-size">
      <div
        ref={measureRef}
        aria-hidden
        inert
        className="invisible absolute top-0 left-0 flex h-0 w-max overflow-hidden"
      >
        {series.map(({ key, color, label, legendLabel }) => (
          <LegendItem
            key={key}
            data-legend-item
            color={color}
            label={legendLabel ?? label}
            isHidden={hidden.has(key)}
          />
        ))}
        <MoreButton data-legend-more count={series.length} />
      </div>
      <div
        ref={containerRef}
        className="-mx-1 flex h-5 min-w-0 items-center gap-1 overflow-hidden"
        onMouseLeave={() => onHover(null)}
      >
        {shown.map(({ key, color, label, legendLabel, fullName }, i) => (
          // The item, rather than its label, triggers the full name's
          // tooltip, so it also shows on keyboard focus.
          <Tooltip
            key={key}
            tip={fullName}
            side="top"
            asChild
            disableHoverableContent
          >
            <LegendItem
              color={color}
              label={legendLabel ?? label}
              className={cn(
                "**:pointer-events-none",
                i === shown.length - 1 ? "min-w-0 shrink" : "shrink-0",
              )}
              {...itemProps(key)}
            />
          </Tooltip>
        ))}
        {overflow.length > 0 && (
          <Popover
            portal
            padding={false}
            placement="bottom-start"
            offset={[0, 4]}
            className="flex max-h-72 max-w-80 min-w-44 flex-col overflow-y-auto py-1 text-xs"
            asChild
            button={({ open }) => (
              <MoreButton count={overflow.length} open={open} />
            )}
          >
            {/* Like a menu, the list takes focus when it opens, and the arrow
                keys move into it, so no item is highlighted until then. */}
            <div
              ref={focusOnMount}
              role="toolbar"
              aria-orientation="vertical"
              aria-label={`${overflow.length} more series`}
              tabIndex={-1}
              className="outline-none"
              onMouseLeave={() => onHover(null)}
              onKeyDown={moveFocusWithArrowKeys}
            >
              {overflow.map(({ key, color, label, legendLabel, fullName }) => (
                <Tooltip
                  key={key}
                  tip={fullName}
                  side="right"
                  asChild
                  disableHoverableContent
                >
                  <LegendItem
                    color={color}
                    label={legendLabel ?? label}
                    className="h-7 w-full max-w-none px-3 **:pointer-events-none"
                    {...itemProps(key)}
                  />
                </Tooltip>
              ))}
            </div>
          </Popover>
        )}
      </div>
    </div>
  );
}

// Module-level, so its identity is stable and React calls it only on mount.
function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

/** Moves focus between the buttons of a list, like a menu's items. */
function moveFocusWithArrowKeys(event: React.KeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll("button")];
  const current = items.indexOf(event.target as HTMLButtonElement);
  const next = {
    ArrowDown: (current + 1) % items.length,
    ArrowUp: (current <= 0 ? items.length : current) - 1,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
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
        "flex h-5 max-w-48 items-center gap-1.5 rounded-sm px-1 whitespace-nowrap transition-colors select-none hover:bg-background-hover focus-visible:ring-1 focus-visible:ring-border-selected focus-visible:ring-inset",
        isHidden
          ? "text-content-tertiary **:text-content-tertiary"
          : "text-content-primary",
        isHovered && "bg-background-hover",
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

function MoreButton({
  count,
  open = false,
  ...props
}: {
  count: number;
  open?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    // eslint-disable-next-line react/forbid-elements -- The popover trigger takes HeadlessUI's props, which @ui/Button doesn't pass through.
    <button
      type="button"
      aria-label={`${count} more series`}
      className={cn(
        "-ml-0.5 flex h-5 shrink-0 items-center gap-0.5 rounded-sm px-1.5 font-medium whitespace-nowrap tabular-nums transition-colors outline-none hover:bg-background-hover hover:text-content-primary data-focus:ring-1 data-focus:ring-border-selected data-focus:ring-inset",
        open
          ? "bg-background-tertiary text-content-primary"
          : "text-content-secondary",
      )}
      {...props}
    >
      +{count}
      <ChevronDownIcon className="size-3" />
    </button>
  );
}
