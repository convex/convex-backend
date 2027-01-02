import { ReactNode } from "react";
import { cn } from "@ui/cn";
import { LoadingLogo } from "@ui/Loading";
import { useAreFunctionsLoaded } from "@common/lib/functions/FunctionsProvider";

/** Holds back the parts of a page which read the function list until it loads. */
export function WaitForFunctions({
  children,
  fallback = (
    <div className={cn("flex size-full items-center justify-center")}>
      <LoadingLogo />
    </div>
  ),
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return useAreFunctionsLoaded() ? children : fallback;
}
