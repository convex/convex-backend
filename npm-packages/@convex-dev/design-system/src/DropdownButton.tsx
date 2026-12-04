import { forwardRef } from "react";
import { ChevronDownIcon } from "@radix-ui/react-icons";
import { Button, ButtonProps } from "@ui/Button";
import { cn } from "@ui/cn";

export type DropdownButtonProps = Omit<ButtonProps, "variant" | "size"> & {
  open: boolean;
  size?: "sm" | "md";
};

/** The trigger for a dropdown such as `Combobox` or a `Popover` of options. */
export const DropdownButton = forwardRef<HTMLElement, DropdownButtonProps>(
  function DropdownButton(
    { open, size = "md", icon, className, children, ...props },
    ref,
  ) {
    return (
      <Button
        ref={ref}
        variant="unstyled"
        className={cn(
          "group flex w-full items-center gap-1",
          "relative truncate rounded-md text-left text-content-primary disabled:cursor-not-allowed disabled:bg-background-tertiary disabled:text-content-secondary",
          "border bg-background-secondary text-sm focus-visible:z-10 focus-visible:border-border-selected focus-visible:outline-hidden",
          "hover:bg-background-tertiary",
          "cursor-pointer",
          open && "z-10 border-border-selected",
          size === "sm" && "px-1.5 py-1 text-xs",
          size === "md" && "p-1.5",
          className,
        )}
        // Omit flattens ButtonProps' link and button variants into one type.
        {...(props as ButtonProps)}
      >
        {icon}
        <div className="truncate">{children}</div>
        {size === "md" && (
          <ChevronDownIcon
            className={cn(
              "ml-auto size-4 text-content-primary transition-all group-disabled:text-content-secondary",
              open && "rotate-180",
            )}
          />
        )}
      </Button>
    );
  },
);
