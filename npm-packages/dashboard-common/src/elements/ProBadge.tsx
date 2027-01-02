import Link from "next/link";
import { Tooltip } from "@ui/Tooltip";

export function ProBadge({ href }: { href: string }) {
  return (
    <Tooltip tip="Only available on the Pro plan" asChild>
      <Link
        href={href}
        className="size-fit shrink-0 rounded-sm bg-util-accent px-1.5 py-0.5 text-xs font-semibold tracking-wider text-white uppercase focus-visible:ring-2 focus-visible:ring-border-selected focus-visible:outline-0"
      >
        Pro
      </Link>
    </Tooltip>
  );
}
