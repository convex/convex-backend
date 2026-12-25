import { ChangeEvent, lazy, Suspense, useRef } from "react";
import classNames from "classnames";
import {
  useFunctionSearchTerm,
  useRootEntries,
} from "@common/lib/functions/FunctionsProvider";
import { NentSwitcher } from "@common/elements/NentSwitcher";
import { MagnifyingGlassIcon } from "@radix-ui/react-icons";
import { cn } from "@ui/cn";
import { menuSearchClassName, menuSearchInputClassName } from "@ui/menuStyles";

// Loaded on first render so that `@pierre/trees`, about 70 kB gzipped, is in
// its own chunk, fetched only on pages that show the sidebar.
const FunctionTree = lazy(() =>
  import("@common/features/functions/components/FunctionTree").then(
    (module) => ({ default: module.FunctionTree }),
  ),
);

export function VirtualizedDirectorySidebar({
  onChangeFunction,
}: {
  onChangeFunction: () => void;
}) {
  const [searchTerm, setSearchTerm] = useFunctionSearchTerm();
  const rootEntries = useRootEntries();
  const onChange = (input: ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(input.currentTarget.value);
  };

  const ref = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);

  return (
    <div
      className={classNames(
        "flex h-full w-full pt-4 flex-col bg-background-secondary overflow-hidden mb-2",
      )}
      ref={ref}
    >
      <div className="mb-2 flex flex-col px-3">
        <NentSwitcher className="mb-4" />
        <h5>Functions</h5>
      </div>
      <div ref={searchBox} className={cn(menuSearchClassName, "mx-3 mb-1")}>
        <MagnifyingGlassIcon className="shrink-0 text-content-secondary" />
        <input
          id="Search functions"
          aria-label="Search functions"
          placeholder="Search functions..."
          onChange={onChange}
          defaultValue={searchTerm}
          type="search"
          spellCheck={false}
          className={menuSearchInputClassName}
        />
      </div>
      <div className="min-h-0 w-full flex-1 pt-1 pb-4">
        <Suspense fallback={null}>
          <FunctionTree
            tree={rootEntries}
            searchTerm={searchTerm}
            onChangeFunction={onChangeFunction}
            searchBox={searchBox}
          />
        </Suspense>
      </div>
    </div>
  );
}
