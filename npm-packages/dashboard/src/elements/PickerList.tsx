import { ReactNode, useEffect, useRef, useState } from "react";
import {
  Combobox as HeadlessCombobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
} from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { Checkbox } from "@ui/Checkbox";
import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";
import { HighlightMatch } from "elements/HighlightMatch";

export type PickerListItem = {
  key: string;
  label: ReactNode;
  // Defaults to the label when it is a string.
  searchText?: string;
  // Shown as a heading above the first item of each group.
  group?: string;
  trailing?: ReactNode;
  // Picking the item opens another list, so → picks it too.
  hasSubmenu?: boolean;
  // Shows a check, or a checkbox when \`multiple\` is set on the list.
  selected?: boolean;
  disabled?: boolean;
  tip?: ReactNode;
  onSelect: () => void;
};

/**
 * The list inside a picker popover: an optional search input, then items
 * navigated with ↑/↓ and picked with Enter. Lists with \`onBack\` go back
 * with ← at the start of the search or Backspace in an empty search.
 */
export function PickerList({
  items,
  label,
  searchPlaceholder,
  onBack,
  multiple = false,
  onQueryChange,
  isLoading = false,
  emptyMessage = "No matches.",
  footer,
  onClose,
}: {
  items: PickerListItem[];
  label: string;
  // Shows a search input. Lists without one still take keyboard input
  // through a visually hidden input.
  searchPlaceholder?: string;
  onBack?: () => void;
  multiple?: boolean;
  onQueryChange?: (query: string) => void;
  isLoading?: boolean;
  emptyMessage?: ReactNode;
  footer?: ReactNode;
  // Called on Escape, which the search input would otherwise take to clear
  // itself.
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const activeRef = useRef<PickerListItem | null>(null);
  // The list remounts with an empty search each time it opens, so a search
  // the caller runs for it is cleared when it closes.
  const onQueryChangeRef = useRef(onQueryChange);
  onQueryChangeRef.current = onQueryChange;
  useEffect(() => () => onQueryChangeRef.current?.(""), []);
  const shown = items.filter((item) =>
    (item.searchText ?? (typeof item.label === "string" ? item.label : ""))
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  // Single-select lists reserve the check column only when an item is
  // selected.
  const showChecks = multiple || items.some((item) => item.selected);
  const renderList = (activeOption: PickerListItem | null) => {
    activeRef.current = activeOption;
    return (
      <div className="flex flex-col text-xs narrow:text-sm">
        <div
          className={cn(
            "flex items-stretch",
            (onBack || searchPlaceholder !== undefined) && "border-b",
          )}
        >
          {onBack && (
            <Button
              variant="unstyled"
              onClick={onBack}
              aria-label="Back"
              className={cn(
                "flex items-center px-2.5 py-2 text-content-secondary hover:bg-background-tertiary hover:text-content-primary",
                searchPlaceholder === undefined
                  ? "flex-1"
                  : "shrink-0 border-r",
              )}
            >
              <ChevronLeftIcon className="size-4 shrink-0" />
            </Button>
          )}
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2 px-3 py-2",
              searchPlaceholder === undefined && "sr-only",
            )}
          >
            <MagnifyingGlassIcon className="shrink-0 text-content-secondary" />
            <ComboboxInput
              autoFocus
              aria-label={label}
              placeholder={searchPlaceholder}
              readOnly={searchPlaceholder === undefined}
              className="min-w-0 flex-1 bg-transparent text-xs text-content-primary placeholder:text-content-tertiary focus:outline-hidden narrow:text-base"
              onChange={(e) => {
                setQuery(e.target.value);
                onQueryChange?.(e.target.value);
              }}
              onKeyDown={(e) => {
                const input = e.currentTarget;
                const atStart =
                  input.selectionStart === 0 && input.selectionEnd === 0;
                const active = activeRef.current;
                if (e.key === "Escape") {
                  e.preventDefault();
                  onClose();
                } else if (e.key === "ArrowRight" && active?.hasSubmenu) {
                  e.preventDefault();
                  active.onSelect();
                } else if (
                  onBack &&
                  ((e.key === "ArrowLeft" && atStart) ||
                    (e.key === "Backspace" && query === ""))
                ) {
                  e.preventDefault();
                  onBack();
                } else if (e.key === "Enter" && active === null) {
                  // Enter picks the first enabled match when no item is
                  // highlighted.
                  const first = shown.find((item) => !item.disabled);
                  if (first) {
                    e.preventDefault();
                    first.onSelect();
                  }
                }
              }}
            />
          </div>
        </div>
        <ComboboxOptions
          static
          className="max-h-64 overflow-y-auto py-1 focus:outline-hidden"
        >
          {shown.map((item, i) => (
            <div key={item.key}>
              {item.group && item.group !== shown[i - 1]?.group && (
                <div
                  className={cn(
                    "px-3 pt-1.5 pb-1 text-xs text-content-tertiary",
                    i > 0 && "mt-1 border-t pt-2",
                  )}
                >
                  {item.group}
                </div>
              )}
              <ComboboxOption
                value={item}
                disabled={item.disabled}
                className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-content-primary data-disabled:cursor-not-allowed data-disabled:text-content-tertiary data-focus:bg-background-tertiary"
              >
                {showChecks &&
                  (multiple ? (
                    <span aria-hidden className="flex">
                      <Checkbox
                        checked={!!item.selected}
                        onChange={() => {}}
                        className="pointer-events-none"
                      />
                    </span>
                  ) : (
                    <CheckIcon
                      className={cn(
                        "size-4 shrink-0",
                        !item.selected && "invisible",
                      )}
                    />
                  ))}
                <span className="min-w-0 grow">
                  <Tooltip tip={item.tip} side="left">
                    <span className="block truncate">
                      {typeof item.label === "string" ? (
                        <HighlightMatch text={item.label} query={query} />
                      ) : (
                        item.label
                      )}
                    </span>
                  </Tooltip>
                </span>
                {item.trailing && (
                  <span className="flex min-w-0 shrink items-center truncate text-xs text-content-secondary">
                    {item.trailing}
                  </span>
                )}
                {item.hasSubmenu && (
                  <ChevronRightIcon className="shrink-0 text-content-secondary" />
                )}
              </ComboboxOption>
            </div>
          ))}
          {shown.length === 0 && (
            <div className="px-3 py-1.5 text-xs text-content-tertiary">
              {isLoading ? "Loading..." : emptyMessage}
            </div>
          )}
        </ComboboxOptions>
        {footer && (
          <div className="border-t px-3 pt-2 pb-1 text-xs text-content-tertiary">
            {footer}
          </div>
        )}
      </div>
    );
  };
  const selected = items.filter((item) => item.selected);
  const by = (a: PickerListItem | null, b: PickerListItem | null) =>
    a?.key === b?.key;
  // The combobox holds the selection so options report aria-selected.
  return multiple ? (
    <HeadlessCombobox
      multiple
      value={selected}
      onChange={(next: PickerListItem[]) => {
        const keys = new Set(next.map((item) => item.key));
        items
          .find((item) => !!item.selected !== keys.has(item.key))
          ?.onSelect();
      }}
      by={by}
    >
      {({ activeOption }) =>
        // The multiple-mode types declare the active option as an array, but
        // it is the single highlighted item.
        renderList(activeOption as unknown as PickerListItem | null)
      }
    </HeadlessCombobox>
  ) : (
    <HeadlessCombobox
      value={selected[0] ?? null}
      onChange={(item: PickerListItem | null) => item?.onSelect()}
      by={by}
    >
      {({ activeOption }) => renderList(activeOption)}
    </HeadlessCombobox>
  );
}
