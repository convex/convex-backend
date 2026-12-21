import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
} from "@headlessui/react";
import { ChevronDownIcon } from "@radix-ui/react-icons";
import {
  format,
  formatDistanceToNow,
  isThisYear,
  isToday,
  isYesterday,
  startOfDay,
} from "date-fns";
import { Fragment, ReactNode } from "react";
import { cn } from "@ui/cn";
import { Sheet } from "@ui/Sheet";
import { Tooltip } from "@ui/Tooltip";

export function AuditLogDateGroups<T>({
  entries,
  getTime,
  getKey,
  renderEntry,
}: {
  entries: T[];
  getTime: (entry: T) => number;
  getKey: (entry: T) => string | number;
  renderEntry: (entry: T) => ReactNode;
}) {
  const groups = new Map<number, T[]>();
  for (const entry of entries) {
    const day = startOfDay(getTime(entry)).getTime();
    const group = groups.get(day);
    if (group) {
      group.push(entry);
    } else {
      groups.set(day, [entry]);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {[...groups].map(([day, dayEntries]) => (
        <section key={day} aria-label={formatDay(day)}>
          <h4 className="mb-2">{formatDay(day)}</h4>
          <Sheet padding={false}>
            {dayEntries.map((entry) => (
              <Fragment key={getKey(entry)}>{renderEntry(entry)}</Fragment>
            ))}
          </Sheet>
        </section>
      ))}
    </div>
  );
}

function formatDay(day: number) {
  if (isToday(day)) {
    return "Today";
  }
  if (isYesterday(day)) {
    return "Yesterday";
  }
  return format(day, isThisYear(day) ? "EEEE, MMMM d" : "EEEE, MMMM d, yyyy");
}

export function AuditLogEntry({
  summary,
  time,
  details,
  leading,
  source,
  ...props
}: {
  summary: ReactNode;
  time: number;
  details?: ReactNode;
  leading?: ReactNode;
  source?: string;
  "data-testid"?: string;
}) {
  const date = new Date(time);
  const hasLeading = leading !== undefined;
  return (
    <Disclosure
      as="div"
      className={cn(
        "grid gap-x-3 border-b px-6 py-2.5 last:border-b-0",
        hasLeading ? "grid-cols-[auto_minmax(0,1fr)]" : "grid-cols-1",
      )}
      data-testid={props["data-testid"]}
    >
      {({ open }) => (
        <>
          {hasLeading && (
            <div className="row-span-2 flex size-7 items-center justify-center self-center">
              {leading}
            </div>
          )}
          <div className="text-sm">{summary}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-content-secondary">
            <Tooltip
              tip={`${date.toLocaleString(undefined, { timeZoneName: "short" })} (${formatDistanceToNow(date, { addSuffix: true })})`}
            >
              <time dateTime={date.toISOString()}>{format(date, "p")}</time>
            </Tooltip>
            {source && (
              <>
                <span aria-hidden>·</span>
                <span>{source}</span>
              </>
            )}
            {details && (
              <>
                <span aria-hidden>·</span>
                <DisclosureButton className="flex items-center gap-0.5 rounded-sm hover:text-content-primary focus-visible:outline-2 focus-visible:outline-border-selected">
                  {open ? "Hide JSON" : "View JSON"}
                  <ChevronDownIcon
                    className={cn("transition-transform", open && "rotate-180")}
                  />
                </DisclosureButton>
              </>
            )}
          </div>
          {details && (
            <DisclosurePanel
              className={cn("mt-2", hasLeading && "col-start-2")}
            >
              {details}
            </DisclosurePanel>
          )}
        </>
      )}
    </Disclosure>
  );
}
