import { omit, isEqual } from "lodash-es";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Combobox as HeadlessCombobox,
  ComboboxButton as HeadlessComboboxButton,
  ComboboxInput as HeadlessComboboxInput,
  ComboboxOption as HeadlessComboboxOption,
  ComboboxOptions as HeadlessComboboxOptions,
  Label,
  Transition,
} from "@headlessui/react";
import { CheckIcon, MagnifyingGlassIcon } from "@radix-ui/react-icons";
import { cn } from "@ui/cn";
import fuzzy from "fuzzy";
import { ButtonProps } from "@ui/Button";
import {
  useFloating,
  autoUpdate,
  offset as offsetMiddleware,
  flip,
  shift,
} from "@floating-ui/react";
import { clientPortal, usePortalContainer } from "./PortalContainer";
import { Tooltip } from "./Tooltip";
import { DropdownButton } from "./DropdownButton";
import { Spinner } from "./Spinner";
import { useIsNarrowScreen } from "./useIsNarrowScreen";
import {
  menuItemClassName,
  menuPanelClassName,
  menuPlacementAttributes,
  menuSearchClassName,
  menuSheetClassName,
  menuSearchInputClassName,
} from "./menuStyles";

const { test } = fuzzy;

// Raising this value above 100 may break pagination in the Convex dashboard.
export const MAX_DISPLAYED_OPTIONS = 100;

export type Option<T> = { label: string; value: T; disabled?: boolean };

export function Combobox<T>({
  options,
  optionsHeader,
  optionsWidth = "fixed",
  selectedOption,
  setSelectedOption,
  buttonClasses,
  innerButtonClasses,
  className,
  allowCustomValue = false,
  customValueLabel = (value) => `Unknown option: "${value}"`,
  label,
  Option,
  searchPlaceholder = "Search...",
  disableSearch = false,
  buttonProps,
  disabled = false,
  unknownLabel = () => "Unknown option",
  labelHidden = true,
  processFilterOption = (option: string) => option,
  onFilterChange,
  placeholder = "Select an option",
  size = "md",
  icon,
  isLoadingOptions = false,
}: {
  label: React.ReactNode;
  labelHidden?: boolean;
  isLoadingOptions?: boolean;
  className?: string;
  optionsHeader?: React.ReactNode;
  onFilterChange?: (filter: string) => void;
  options: Readonly<Option<T>[]>;
  placeholder?: string;
  searchPlaceholder?: string;
  disableSearch?: boolean;
  // "full" only works if the options dropdown
  // fits inside of the ComboBox's ancestor elements,
  // or if the ancestors allow overflow.
  optionsWidth?: "full" | "fixed" | "fit";
  selectedOption?: T | null;
  setSelectedOption: (option: T | null) => void;
  buttonClasses?: string;
  buttonProps?: Omit<ButtonProps, "href">;
  innerButtonClasses?: string;
  allowCustomValue?: boolean;
  /** The label of the row that picks the typed text as a custom value. */
  customValueLabel?: (value: string) => React.ReactNode;
  Option?: React.ComponentType<{
    label: string;
    value: T;
    inButton: boolean;
    disabled?: boolean;
  }>;
  disabled?: boolean;
  unknownLabel?: (value: T) => string;
  processFilterOption?: (option: string) => string;
  size?: "sm" | "md";
  icon?: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const portalContainer = usePortalContainer();
  const [referenceElement, setReferenceElement] =
    useState<HTMLDivElement | null>(null);
  const [popperElement, setPopperElement] = useState<HTMLDivElement | null>(
    null,
  );

  // Force tabindex to 0 - HeadlessUI sets tabIndex={-1} on the button when
  // a ComboboxInput exists, but our input is inside the portal and only
  // rendered when open.
  useEffect(() => {
    if (referenceElement?.children[0]) {
      (referenceElement.children[0] as HTMLElement).tabIndex = 0;
    }
  }, [referenceElement]);

  const [isOpen, setIsOpen] = useState(false);
  const wasOpen = useRef(false);
  // A stable identity makes React run this only when the list mounts. An inline
  // ref runs on every render and would reset the user's scroll position.
  const scrollListToTop = useCallback((el: HTMLDivElement | null) => {
    el?.scrollTo?.(0, 0);
  }, []);
  const isNarrow = useIsNarrowScreen();

  // Restore focus to the button when the dropdown closes
  useEffect(() => {
    if (
      wasOpen.current &&
      !isOpen &&
      document.activeElement === document.body
    ) {
      const button = referenceElement?.querySelector("button");
      button?.focus();
    }
    wasOpen.current = isOpen;
  }, [isOpen, referenceElement]);

  const { floatingStyles, placement } = useFloating({
    placement: "bottom-start",
    middleware: [offsetMiddleware(4), flip(), shift()],
    whileElementsMounted: autoUpdate,
    elements: { reference: referenceElement, floating: popperElement },
  });

  // Calculate width based on optionsWidth prop
  const getOptionsWidth = () => {
    if (!referenceElement) return undefined;

    if (optionsWidth === "full") {
      return `${referenceElement.offsetWidth}px`;
    }
    if (optionsWidth === "fixed") {
      return "240px";
    }
    return undefined; // auto width for "fit"
  };

  // If onFilterChange is defined, it indicates the creator of the Combobox will handle filtering options.
  const filtered =
    query === "" || onFilterChange !== undefined
      ? options
      : options.filter((option) =>
          test(query, processFilterOption(option.label)),
        );

  const hasMoreThanMaxOptions = filtered.length > MAX_DISPLAYED_OPTIONS;
  const displayedOptions = hasMoreThanMaxOptions
    ? filtered.slice(0, MAX_DISPLAYED_OPTIONS)
    : filtered;

  const selectedOptionData = options.find((o) =>
    isEqual(selectedOption, o.value),
  );

  // Reset the filter when the dropdown opens
  useEffect(() => {
    if (isOpen) {
      void onFilterChange?.("");
    }
  }, [isOpen, onFilterChange]);

  return (
    <HeadlessCombobox
      value={
        selectedOptionData ? selectedOptionData.value : (selectedOption ?? null)
      }
      onChange={(option) => {
        setSelectedOption(option);
        setQuery("");
      }}
      disabled={disabled}
    >
      {({ open }) => {
        // Update isOpen state when open changes
        // This effect runs on every render, but we only need to update
        // isOpen when open changes, so it's safe to call here
        if (open !== isOpen) {
          setIsOpen(open);
        }

        return (
          <div className={labelHidden ? "contents" : "flex flex-col gap-1"}>
            <Label
              hidden={labelHidden}
              className="text-left text-sm text-content-primary"
            >
              {label}
            </Label>
            <div className={cn("relative", className)}>
              <div
                ref={setReferenceElement}
                className={cn("relative flex w-60 items-center", buttonClasses)}
              >
                <Tooltip
                  tip={buttonProps?.tip}
                  side={buttonProps?.tipSide}
                  disableHoverableContent={
                    buttonProps?.tipDisableHoverableContent
                  }
                  asChild
                >
                  <HeadlessComboboxButton
                    as={DropdownButton}
                    open={open}
                    size={size}
                    icon={icon}
                    data-testid={`combobox-button-${label}`}
                    className={innerButtonClasses}
                    {
                      // <HeadlessComboboxButton as={Button} tip="…" /> causes a state update loop since Headless UI 2.0
                      // (presumably because Headless UI and the tooltip both want to update the ref).
                      // To circumvent this issue, we place the <Tooltip /> component as a parent of <HeadlessComboboxButton />
                      ...omit(
                        buttonProps,
                        "tip",
                        "tipSide",
                        "tipDisableHoverableContent",
                        "size",
                      )
                    }
                  >
                    {selectedOptionData ? (
                      Option ? (
                        <Option
                          inButton
                          label={selectedOptionData.label}
                          value={selectedOptionData.value}
                          disabled={selectedOptionData.disabled}
                        />
                      ) : (
                        selectedOptionData.label
                      )
                    ) : selectedOption !== null &&
                      selectedOption !== undefined ? (
                      <span className="text-content-tertiary">
                        {unknownLabel(selectedOption)}
                      </span>
                    ) : (
                      <span className="text-content-tertiary">
                        {placeholder}
                      </span>
                    )}
                  </HeadlessComboboxButton>
                </Tooltip>
              </div>
              {clientPortal(
                <Transition show={open}>
                  <div
                    ref={isNarrow ? undefined : setPopperElement}
                    style={
                      isNarrow
                        ? undefined
                        : {
                            ...floatingStyles,
                            width: getOptionsWidth(),
                          }
                    }
                    {...(isNarrow ? {} : menuPlacementAttributes(placement))}
                    className={
                      isNarrow
                        ? "fixed inset-0 z-50 flex items-end"
                        : "z-50 animate-menuIn"
                    }
                  >
                    {isNarrow && (
                      <div
                        className="absolute inset-0 bg-black/50"
                        aria-hidden="true"
                      />
                    )}
                    <HeadlessComboboxOptions
                      modal={false}
                      static
                      className={cn(
                        menuPanelClassName,
                        "flex flex-col focus:outline-hidden",
                        isNarrow ? menuSheetClassName : "max-h-59",
                      )}
                    >
                      {optionsHeader && (
                        <div className="mb-1 border-b pb-1">
                          {optionsHeader}
                        </div>
                      )}
                      {disableSearch ? (
                        // Hidden input to enable keyboard navigation
                        // (arrow keys, Enter, Escape) via HeadlessUI
                        <HeadlessComboboxInput
                          onChange={() => {}}
                          value=""
                          autoFocus
                          className="sr-only"
                          aria-hidden
                        />
                      ) : (
                        <div className={cn(menuSearchClassName, "mb-1")}>
                          {isLoadingOptions ? (
                            <div className="animate-fadeInFromLoading">
                              <Spinner className="size-3" />
                            </div>
                          ) : (
                            <MagnifyingGlassIcon className="shrink-0 animate-fadeInFromLoading text-content-secondary" />
                          )}
                          <HeadlessComboboxInput
                            onChange={(event) => {
                              setQuery(event.target.value);
                              onFilterChange?.(event.target.value);
                            }}
                            value={query}
                            autoFocus
                            className={menuSearchInputClassName}
                            placeholder={searchPlaceholder}
                          />
                        </div>
                      )}
                      <div
                        className="scrollbar min-h-0 flex-1 overflow-auto"
                        ref={scrollListToTop}
                      >
                        <div className="flex min-w-fit flex-col">
                          {displayedOptions.map((option, idx) => (
                            <HeadlessComboboxOption
                              key={idx}
                              value={option.value}
                              disabled={option.disabled}
                              className={cn(
                                menuItemClassName,
                                "w-fit min-w-full",
                              )}
                            >
                              {({ selected }) => (
                                <>
                                  <span className="block w-full whitespace-nowrap">
                                    {Option ? (
                                      <Option
                                        label={option.label}
                                        value={option.value}
                                        inButton={false}
                                        disabled={option.disabled}
                                      />
                                    ) : (
                                      option.label
                                    )}
                                  </span>
                                  <CheckIcon
                                    aria-hidden
                                    className={cn(
                                      "ml-auto size-4 shrink-0 text-content-primary",
                                      !selected && "invisible",
                                    )}
                                  />
                                </>
                              )}
                            </HeadlessComboboxOption>
                          ))}

                          {hasMoreThanMaxOptions && (
                            <div className="w-fit min-w-full cursor-default px-2 py-1.5 text-content-tertiary select-none">
                              Too many options to display, use the search bar to
                              refine this list.
                            </div>
                          )}

                          {/* Allow users to type a custom value */}
                          {allowCustomValue &&
                            !isLoadingOptions &&
                            query.length > 0 &&
                            !filtered.some(
                              (x) => x.value === query || x.label === query,
                            ) && (
                              <HeadlessComboboxOption
                                value={query}
                                className={cn(
                                  menuItemClassName,
                                  "w-fit min-w-full",
                                )}
                              >
                                {customValueLabel(query)}
                              </HeadlessComboboxOption>
                            )}

                          {filtered.length === 0 && !allowCustomValue && (
                            <div className="overflow-hidden px-2 py-1.5 text-ellipsis text-content-secondary">
                              No options matching "{query}".
                            </div>
                          )}
                          {filtered.length === 0 && isLoadingOptions && (
                            <div className="overflow-hidden px-2 py-1.5 text-content-secondary">
                              Loading options...
                            </div>
                          )}
                        </div>
                      </div>
                    </HeadlessComboboxOptions>
                  </div>
                </Transition>,
                portalContainer,
              )}
            </div>
          </div>
        );
      }}
    </HeadlessCombobox>
  );
}
