import { Loading } from "@ui/Loading";
import { cn } from "@ui/cn";

const BLOCK_CLASS_NAME = "animate-none rounded-md bg-background-tertiary/50";

/**
 * Placeholder for a usage chart and its legend while data loads, sized like
 * the loaded chart (`h-56` plot, then the legend's header row and its
 * four rows) so the card keeps its height when the data arrives.
 */
export function UsageChartSkeleton({
  withLegend = true,
}: {
  withLegend?: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <UsageSkeletonBlock className={withLegend ? "h-56" : "h-48"} />
      {withLegend && (
        <div className="-mx-4 flex flex-col gap-2">
          <div className="flex h-[33px] scrollbar-gutter-stable items-center justify-between gap-4 overflow-y-hidden border-y px-6">
            <Loading
              fullHeight={false}
              className={cn(BLOCK_CLASS_NAME, "h-3 w-20")}
            />
            <span className="flex items-center gap-8">
              <Loading
                fullHeight={false}
                className={cn(BLOCK_CLASS_NAME, "h-3 w-10")}
              />
              <Loading
                fullHeight={false}
                className={cn(BLOCK_CLASS_NAME, "h-3 w-16")}
              />
            </span>
          </div>
          <Loading
            fullHeight={false}
            className={cn(BLOCK_CLASS_NAME, "mx-4 h-34")}
          />
        </div>
      )}
    </div>
  );
}

// One placeholder block, sized by `className`, such as a plot whose legend is
// elsewhere or a table cell.
export function UsageSkeletonBlock({ className }: { className: string }) {
  return (
    <Loading fullHeight={false} className={cn(BLOCK_CLASS_NAME, className)} />
  );
}
