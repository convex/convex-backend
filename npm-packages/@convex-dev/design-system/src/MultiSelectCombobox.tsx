import {
  CheckIcon,
  ChevronDownIcon,
  MagnifyingGlassIcon,
} from "@radix-ui/react-icons";
import {
  Combobox as HeadlessCombobox,
  ComboboxButton as HeadlessComboboxButton,
  ComboboxOptions as HeadlessComboboxOptions,
  ComboboxOption as HeadlessComboboxOption,
  ComboboxInput as HeadlessComboboxInput,
  Label,
  Transition,
} from "@headlessui/react";
import React, { useRef, useState, useEffect } from "react";
import classNames from "classnames";
import { cn } from "@ui/cn";
import { useHoverDirty } from "react-use";
import { test } from "fuzzy";
import { Button } from "@ui/Button";
import {
  useFloating,
  autoUpdate,
  offset as offsetMiddleware,
  flip,
  shift,
} from "@floating-ui/react";
import { clientPortal, usePortalContainer } from "./PortalContainer";
import { useIsNarrowScreen } from "./useIsNarrowScreen";
import {
  menuItemClassName,
  menuPanelClassName,
  menuPlacementAttributes,
  menuSearchClassName,
  menuSheetClassName,
  menuSearchInputClassName,
} from "./menuStyles";

const MAX_DISPLAYED_OPTIONS = 100;

export type MultiSelectValue = string[] | "all";

export function MultiSelectCombobox({
  options,
  selectedOptions,
  setSelectedOptions,
  unit,
  unitPlural,
  label,
  labelHidden = false,
  Option,
  disableSearch = false,
  processFilterOption = (option) => option,
}: {
  options: string[];
  selectedOptions: MultiSelectValue;
  setSelectedOptions(newValue: MultiSelectValue): void;
  unit: string;
  unitPlural: string;
  label: string;
  labelHidden?: boolean;
  Option?: React.ComponentType<{ label: string; inButton: boolean }>;
  disableSearch?: boolean;
  processFilterOption?: (option: string) => string;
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
  const isNarrow = useIsNarrowScreen();

  // Restore focus to the button when the dropdown closes
  useEffect(() => {
    if (wasOpen.current && !isOpen) {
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

  // Get the width for the dropdown
  const getOptionsWidth = () => {
    if (!referenceElement) return undefined;
    return `${referenceElement.offsetWidth}px`;
  };

  const filteredOptions =
    query === ""
      ? options
      : options.filter((option) => test(query, processFilterOption(option)));

  const hasMoreThanMax = filteredOptions.length > MAX_DISPLAYED_OPTIONS;
  const displayedOptions = hasMoreThanMax
    ? filteredOptions.slice(0, MAX_DISPLAYED_OPTIONS)
    : filteredOptions;

  // Convert to internal array representation for Combobox
  const selectedArray = selectedOptions === "all" ? options : selectedOptions;

  const count =
    selectedOptions === "all"
      ? options.length
      : selectedOptions.filter((name) => name !== "_other").length;

  const displayValue =
    selectedOptions === "all"
      ? `All ${unitPlural}`
      : `${count} ${count !== 1 ? unitPlural : unit}`;

  const handleSelectAll = () => {
    if (selectedOptions === "all") {
      setSelectedOptions([]);
    } else {
      setSelectedOptions("all");
    }
  };

  return (
    <HeadlessCombobox
      value={selectedArray}
      onChange={(newSelection) => {
        // Check if all options are selected and convert to "all" state
        if (newSelection.length === options.length) {
          setSelectedOptions("all");
        } else {
          setSelectedOptions(newSelection);
        }
      }}
      multiple
    >
      {({ open }) => {
        // Update isOpen state when open changes
        if (open !== isOpen) {
          setIsOpen(open);
        }

        return (
          <>
            <Label
              className={classNames(
                "flex gap-1 text-sm font-semibold",
                labelHidden ? "hidden" : "mb-2",
              )}
              hidden={labelHidden}
            >
              {label}
            </Label>

            <div className="relative">
              <div
                ref={setReferenceElement}
                className={cn("relative flex items-center")}
              >
                <HeadlessComboboxButton
                  className={classNames(
                    "flex gap-2 w-full justify-between",
                    "truncate relative rounded-md py-1.5 px-1.5 text-left text-sm text-content-primary disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-background-secondary",
                    "border",
                    "focus:border-border-selected focus:outline-hidden bg-background-secondary hover:bg-background-hover",
                    open && "border-border-selected",
                  )}
                >
                  {displayValue}
                  <ChevronDownIcon
                    className={cn(
                      "relative z-30 -ml-6 size-5 text-content-primary transition-all",
                      open && "rotate-180",
                    )}
                  />
                </HeadlessComboboxButton>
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
                        isNarrow
                          ? menuSheetClassName
                          : "max-h-60 w-fit max-w-80 min-w-full",
                      )}
                    >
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
                          <MagnifyingGlassIcon className="shrink-0 text-content-secondary" />
                          <HeadlessComboboxInput
                            onChange={(event) => setQuery(event.target.value)}
                            value={query}
                            autoFocus
                            placeholder={`Search ${unitPlural}...`}
                            className={menuSearchInputClassName}
                          />
                        </div>
                      )}
                      <div className="scrollbar min-h-0 flex-1 overflow-auto">
                        <div className="flex min-w-fit flex-col">
                          {/* eslint-disable-next-line react/forbid-elements */}
                          <button
                            type="button"
                            className={cn(
                              menuItemClassName,
                              "w-full pl-8 hover:bg-background-hover",
                            )}
                            onClick={handleSelectAll}
                          >
                            {selectedOptions === "all"
                              ? "Deselect all"
                              : "Select all"}
                          </button>

                          {displayedOptions.map((option) => (
                            <ComboboxOption
                              key={option}
                              value={option}
                              label={
                                Option ? (
                                  <Option label={option} inButton={false} />
                                ) : (
                                  option
                                )
                              }
                              onOnly={() => {
                                setSelectedOptions([option]);
                              }}
                            />
                          ))}

                          {hasMoreThanMax && (
                            <div className="w-fit min-w-full cursor-default px-2 py-1.5 text-content-tertiary select-none">
                              Too many items to display, use the search bar to
                              refine this list.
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
          </>
        );
      }}
    </HeadlessCombobox>
  );
}

function ComboboxOption({
  value,
  label,
  onOnly,
}: {
  value: string;
  label: React.ReactNode | string;
  onOnly: () => void;
}) {
  const onlyRefs = useRef<HTMLElement | null>(null);
  // react-use's types predate React 19's nullable RefObject.
  const isHoveringOnly = useHoverDirty(onlyRefs as React.RefObject<Element>);
  return (
    <HeadlessComboboxOption
      value={value}
      className={cn(menuItemClassName, "group w-fit min-w-full")}
      disabled={isHoveringOnly}
    >
      {({ selected }) => (
        <>
          {selected ? (
            <CheckIcon
              className="h-4 min-w-4 text-content-primary"
              aria-hidden="true"
            />
          ) : (
            <span className="min-w-4" />
          )}
          <span className="flex w-full gap-2 whitespace-nowrap">
            {label}
            <Button
              ref={onlyRefs}
              className="invisible text-xs font-normal text-content-secondary group-hover:visible hover:underline"
              variant="unstyled"
              onClick={onOnly}
            >
              only
            </Button>
          </span>
        </>
      )}
    </HeadlessComboboxOption>
  );
}
