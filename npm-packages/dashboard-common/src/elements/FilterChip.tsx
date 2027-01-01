import { ReactNode } from "react";
import { Cross2Icon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { Popover } from "@ui/Popover";
import { cn } from "@ui/cn";

/**
 * A toolbar filter at toolbar height, matching the chips of the data page's
 * filter bar: "Label: value" opens a popover, and × removes the filter when
 * `onRemove` is set.
 */
export function FilterChip({
  label,
  value,
  valueMuted = false,
  removeLabel,
  onRemove,
  popoverClassName = "w-72",
  className,
  children,
}: {
  label: string;
  value: ReactNode;
  // Styles the value as a placeholder, for a filter without a value yet.
  valueMuted?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
  popoverClassName?: string;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-[34px] w-fit max-w-full min-w-0 items-stretch overflow-hidden rounded-md border bg-background-secondary text-sm has-aria-expanded:border-border-selected",
        className,
      )}
    >
      <Popover
        placement="bottom-start"
        portal
        asChild
        padding={false}
        className={popoverClassName}
        button={
          <Button
            variant="unstyled"
            className={cn(
              "flex h-full min-w-0 items-center gap-1 pl-2.5 hover:bg-background-tertiary",
              onRemove ? "pr-1" : "pr-2.5",
            )}
          >
            <span className="font-semibold">{label}:</span>
            <span
              className={cn("truncate", valueMuted && "text-content-secondary")}
            >
              {value}
            </span>
          </Button>
        }
      >
        {({ close }) => <>{children(close)}</>}
      </Popover>
      {onRemove && (
        <Button
          variant="unstyled"
          aria-label={removeLabel}
          tip={removeLabel}
          onClick={onRemove}
          className="mr-1.5 flex items-center self-center rounded-full p-0.5 text-content-secondary hover:bg-background-tertiary hover:text-content-primary"
          icon={<Cross2Icon className="size-3.5" />}
        />
      )}
    </div>
  );
}
