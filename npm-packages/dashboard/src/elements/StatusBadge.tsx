import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";

type StatusTone = "success" | "warning" | "error" | "neutral";

const TONE_CLASSES: Record<StatusTone, string> = {
  success: "bg-background-success text-content-primary",
  warning: "bg-background-warning text-content-warning",
  error: "bg-background-error text-content-error",
  neutral: "text-content-secondary",
};

export function StatusBadge({
  label,
  tone,
  tip,
}: {
  label: string;
  tone: StatusTone;
  tip?: React.ReactNode;
}) {
  const badge = (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-xs",
        TONE_CLASSES[tone],
      )}
    >
      {label}
    </span>
  );
  return tip ? (
    <Tooltip tip={tip} side="right">
      {badge}
    </Tooltip>
  ) : (
    badge
  );
}

const DOT_CLASSES: Record<StatusTone, string> = {
  success: "bg-util-success",
  warning: "bg-util-warning",
  error: "bg-util-error",
  neutral: "bg-neutral-8 dark:bg-neutral-4",
};

// The in-table counterpart to the pill, matching the invoices table: a pill
// per row turns a list into a column of lozenges, while a dot carries the same
// tone at the weight of the text beside it.
export function StatusDot({
  label,
  tone,
  tip,
}: {
  label: string;
  tone: StatusTone;
  tip?: React.ReactNode;
}) {
  const status = (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap",
        tone === "error" ? "text-content-error" : "text-content-primary",
      )}
    >
      <span
        className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASSES[tone])}
      />
      {label}
    </span>
  );
  return tip ? (
    <Tooltip tip={tip} side="right">
      {status}
    </Tooltip>
  ) : (
    status
  );
}
