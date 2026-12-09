import {
  CrossCircledIcon,
  ExclamationTriangleIcon,
} from "@radix-ui/react-icons";
import { cn } from "@ui/cn";

type CalloutVariant =
  | "instructions"
  | "error"
  | "hint"
  | "localDev"
  | "upsell"
  | "success";

const classes: Record<CalloutVariant, string> = {
  error:
    // The themed error colors differ by mode, so the tint mixes in one red.
    // eslint-disable-next-line no-restricted-syntax
    "border-[color-mix(in_srgb,var(--red-500)_12%,var(--border-transparent))] bg-[color-mix(in_srgb,var(--red-500)_6%,var(--background-tertiary))]",
  instructions:
    "border-[color-mix(in_srgb,var(--yellow-500)_12%,var(--border-transparent))] bg-[color-mix(in_srgb,var(--yellow-500)_6%,var(--background-tertiary))]",
  hint: "bg-util-accent/10 dark:bg-util-accent/30",
  upsell: "bg-util-accent/10 dark:bg-util-accent/30",
  localDev:
    "bg-teal-100 border border-teal-500 dark:bg-teal-900 text-content-primary",
  success: "bg-background-success text-content-primary",
};

const icons: Partial<Record<CalloutVariant, React.ReactNode>> = {
  error: (
    <CrossCircledIcon
      aria-hidden
      className="mt-0.5 mr-2.5 size-4 shrink-0 text-content-error"
    />
  ),
  instructions: (
    <ExclamationTriangleIcon
      aria-hidden
      className="mt-0.5 mr-2.5 size-4 shrink-0 text-content-warning"
    />
  ),
};

export function Callout({
  variant = "instructions",
  children,
  className,
  ...props
}: {
  variant?: CalloutVariant;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        `mt-2 flex max-w-prose rounded-lg border p-3 text-sm ${classes[variant]}`,
        className,
      )}
      role="alert"
      {...props}
    >
      {icons[variant]}
      {children}
    </div>
  );
}
