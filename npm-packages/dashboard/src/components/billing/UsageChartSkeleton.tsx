import { Loading } from "@ui/Loading";
import { cn } from "@ui/cn";

const BLOCK_CLASS_NAME = "animate-none rounded-md bg-background-tertiary/50";

/**
 * Placeholder for a usage chart and its legend while data loads, sized like
 * the loaded chart (`h-56` plot, then the legend's empty header row and its
 * four rows) so the card keeps its height when the data arrives.
 */
export function UsageChartSkeleton({
  withLegend = true,
}: {
  withLegend?: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <UsagePlotSkeleton className={withLegend ? "h-56" : "h-48"} />
      {withLegend && (
        <div className="-mx-4 flex flex-col gap-2">
          <div className="h-[33px] border-y" />
          <Loading
            fullHeight={false}
            className={cn(BLOCK_CLASS_NAME, "mx-4 h-34")}
          />
        </div>
      )}
    </div>
  );
}

// Placeholder for a chart's plot alone, for charts whose legend is elsewhere.
export function UsagePlotSkeleton({ className }: { className: string }) {
  return (
    <Loading fullHeight={false} className={cn(BLOCK_CLASS_NAME, className)} />
  );
}
