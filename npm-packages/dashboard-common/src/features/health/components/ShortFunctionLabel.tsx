import type { ReactNode } from "react";
import {
  displayName,
  functionIdentifierFromValue,
} from "@common/lib/functions/generateFileTree";
import { shortFunctionNames } from "@common/lib/functions/shortFunctionNames";
import { PuzzlePieceIcon } from "@common/elements/icons";
import { Tooltip, type TooltipSide } from "@ui/Tooltip";

/**
 * A function's short name, with `tip` (its full path and component) on hover.
 */
function ShortFunctionLabel({
  shortName,
  tip,
  componentPath,
  suffix,
  side = "top",
}: {
  shortName: string;
  tip?: string;
  componentPath?: string;
  suffix?: string;
  side?: TooltipSide;
}) {
  return (
    // asChild keeps the trigger a span, since the label can sit inside a
    // legend item's button.
    <Tooltip asChild side={side} tip={tip} maxWidthClassName="max-w-[24rem]">
      <span className="flex max-w-full min-w-0 items-center gap-1">
        {componentPath && <PuzzlePieceIcon className="shrink-0" />}
        <span className="min-w-0 truncate">{shortName}</span>
        {suffix && (
          // Shrinks faster than the function name, so the function name keeps
          // more of the room in a narrow legend.
          <span className="flex min-w-12 shrink-3 items-center gap-1">
            <span className="text-content-tertiary">→</span>
            <span className="min-w-0 truncate">{suffix}</span>
          </span>
        )}
      </span>
    </Tooltip>
  );
}

export type ShortLabelFunction = {
  key: string;
  displayName: string;
  componentPath?: string;
  /** The table, for subscription invalidations. */
  table?: string;
};

export type ShortFunctionLabelInfo = {
  label: ReactNode;
  /** The full name, when the label can leave part of it out. */
  tip?: string;
};

/**
 * Labels that drop as much of each function's module path as they can while
 * still telling `functions` apart.
 */
export function shortFunctionLabels(
  functions: ShortLabelFunction[],
  side?: TooltipSide,
): Map<string, ShortFunctionLabelInfo> {
  const shortNames = shortFunctionNames(functions);
  return new Map(
    functions.map((fn, i) => {
      const { module, name, separator } = shortNames[i];
      const shortName = module ? `${module}${separator}${name}` : name;
      const path = fn.componentPath
        ? `${fn.componentPath}/${fn.displayName}`
        : fn.displayName;
      // The table can be truncated in the label, so the tip always shows it.
      const tip = fn.table
        ? `${path} → ${fn.table}`
        : path !== shortName
          ? path
          : undefined;
      return [
        fn.key,
        {
          label: (
            <ShortFunctionLabel
              key={fn.key}
              shortName={shortName}
              tip={tip}
              componentPath={fn.componentPath}
              suffix={fn.table}
              side={side}
            />
          ),
          tip,
        },
      ];
    }),
  );
}

/** The `ShortLabelFunction` for a function identifier value. */
export function shortLabelFunction(key: string): ShortLabelFunction {
  const { identifier, componentPath } = functionIdentifierFromValue(key);
  return { key, displayName: displayName(identifier), componentPath };
}
