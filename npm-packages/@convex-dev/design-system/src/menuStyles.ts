import type { Placement } from "@floating-ui/react";

export const menuSurfaceClassName =
  "rounded-xl border bg-background-raised shadow-raised dark:border-white/8";

export const menuPanelClassName = `${menuSurfaceClassName} p-1 text-xs narrow:text-sm`;

export const menuSheetClassName =
  "relative max-h-[70dvh] w-full rounded-t-xl rounded-b-none border-b-0 pb-2 shadow-xl";

export const menuItemClassName =
  "my-0.5 flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-content-primary select-none narrow:text-sm pointer-coarse:py-3 data-focus:bg-background-hover disabled:cursor-not-allowed disabled:fill-content-tertiary disabled:text-content-tertiary aria-disabled:cursor-not-allowed aria-disabled:fill-content-tertiary aria-disabled:text-content-tertiary data-disabled:cursor-not-allowed data-disabled:text-content-tertiary";

export const menuSearchClassName =
  "flex items-center gap-2 rounded-lg border bg-white px-2 focus-within:border-border-selected dark:bg-black/20";

export const menuSearchInputClassName =
  "w-full truncate bg-transparent py-1.5 text-left text-xs text-content-primary placeholder:text-content-tertiary focus:outline-hidden narrow:text-base";

export function menuPlacementAttributes(placement: Placement) {
  return { "data-side": placement.split("-")[0] };
}
