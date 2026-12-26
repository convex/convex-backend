import {
  useFloating,
  autoUpdate,
  offset as offsetMiddleware,
  flip,
  shift,
} from "@floating-ui/react";
import { Transition } from "@headlessui/react";
import { CheckCircledIcon } from "@radix-ui/react-icons";
import { menuPlacementAttributes } from "@ui/menuStyles";

type CopiedPopperProps = {
  referenceElement: HTMLElement | null;
  copiedPopperElement: HTMLDivElement | null;
  setCopiedPopperElement: (element: HTMLDivElement | null) => void;
  show: boolean;
  message?: string;
  placement?:
    | "bottom-start"
    | "bottom"
    | "bottom-end"
    | "top-start"
    | "top"
    | "top-end";
  offset?: [number, number];
};

export function CopiedPopper({
  referenceElement,
  copiedPopperElement,
  setCopiedPopperElement,
  show,
  message = "Copied",
  placement = "bottom-start",
  offset = [0, 4],
}: CopiedPopperProps) {
  const { floatingStyles, placement: finalPlacement } = useFloating({
    placement,
    middleware: [
      offsetMiddleware({ mainAxis: offset[1], crossAxis: offset[0] }),
      flip(),
      shift(),
    ],
    whileElementsMounted: autoUpdate,
    elements: { reference: referenceElement, floating: copiedPopperElement },
  });

  return (
    <Transition show={show}>
      <div
        ref={setCopiedPopperElement}
        style={floatingStyles}
        {...menuPlacementAttributes(finalPlacement)}
        className="z-50 flex animate-menuIn items-center gap-1 rounded-md border bg-background-secondary px-1.5 py-1 text-xs shadow-xs"
        data-testid="copied-popper"
      >
        <CheckCircledIcon />
        {message}
      </div>
    </Transition>
  );
}
