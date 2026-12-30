import { Sheet } from "@ui/Sheet";
import { HelpTooltip } from "@ui/HelpTooltip";
import { cn } from "@ui/cn";
import { formatNumberCompact } from "@common/lib/format";

export function SummaryCard({
  title,
  tip,
  count,
  background,
  footer,
  actionLabel,
  onClick,
}: {
  title: string;
  tip: string;
  count: number | undefined;
  background?: React.ReactNode;
  footer: React.ReactNode;
  actionLabel: string;
  onClick?: () => void;
}) {
  return (
    <Sheet
      className="flex w-48 flex-col bg-transparent lg:@max-[72rem]:grow"
      padding={false}
    >
      <div
        className={cn(
          "relative flex grow flex-col gap-2 overflow-hidden rounded-lg bg-background-secondary p-2 py-3 lg:px-4 lg:@max-[72rem]:gap-0.5 lg:@max-[72rem]:py-2",
          onClick && "transition-colors hover:bg-background-tertiary",
        )}
      >
        {background}
        {onClick && (
          // eslint-disable-next-line react/forbid-elements -- Covers the card so the help tooltip's button isn't nested inside another button
          <button
            type="button"
            aria-label={actionLabel}
            onClick={onClick}
            className="absolute inset-0 z-1 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-util-accent"
          />
        )}
        <div className="relative flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-content-primary">
            {title}
          </span>
          <span className="relative z-2 flex">
            <HelpTooltip>{tip}</HelpTooltip>
          </span>
        </div>
        <div className="relative flex grow items-center justify-center">
          {count === undefined ? (
            <div
              aria-busy="true"
              className="h-12 w-20 animate-pulse rounded-sm bg-background-tertiary motion-reduce:animate-none lg:@max-[72rem]:h-9"
            />
          ) : (
            // eslint-disable-next-line no-restricted-syntax -- A display numeral rather than a heading
            <span className="text-5xl font-extrabold text-content-primary tabular-nums lg:@max-[72rem]:text-3xl">
              {formatNumberCompact(count, 1)}
            </span>
          )}
        </div>
        {footer}
      </div>
    </Sheet>
  );
}
