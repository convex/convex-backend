import { PropsWithChildren } from "react";
import { Tooltip, TooltipSide } from "./Tooltip";
import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";
import { cn } from "./cn";

export function HelpTooltip({
  children,
  tipSide,
  maxWidthClassName,
  className,
  "aria-label": ariaLabel = "Show help",
}: PropsWithChildren<{
  tipSide?: TooltipSide;
  maxWidthClassName?: string;
  className?: string;
  "aria-label"?: string;
}>) {
  return (
    <Tooltip
      tip={children}
      side={tipSide}
      aria-label={ariaLabel}
      maxWidthClassName={maxWidthClassName}
      className={cn(
        "rounded-full focus-visible:ring-2 focus-visible:ring-border-selected",
        className,
      )}
    >
      <QuestionMarkCircledIcon className="text-content-tertiary" />
    </Tooltip>
  );
}
