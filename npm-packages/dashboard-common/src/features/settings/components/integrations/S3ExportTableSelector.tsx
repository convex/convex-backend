import { REPLAY_MASK_CLASS } from "@common/lib/sessionReplay";
import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
} from "@headlessui/react";
import { ChevronDownIcon, ChevronRightIcon } from "@radix-ui/react-icons";
import { useState } from "react";
import useSWR from "swr";
import { SyncSelection } from "system-udfs/convex/_system/frontend/common";
import { Callout } from "@ui/Callout";
import { Button } from "@ui/Button";
import { Checkbox } from "@ui/Checkbox";
import { TextInput } from "@ui/TextInput";
import {
  deploymentAuthMiddleware,
  useDeploymentIsDisconnected,
} from "@common/lib/deploymentApi";
import { deploymentFetch } from "@common/lib/fetching";
import { formatBytes, formatNumberCompact } from "@common/lib/format";
import {
  ExportTables,
  newTablesIncluded,
  parseExportTables,
  selectedTableSize,
  selectTables,
  setLaterComponentsIncluded,
  setNewTablesIncluded,
  TableSize,
  tableIncluded,
  tableNames,
} from "./s3ExportSelection";

export function formatTableSize({ documents, bytes }: TableSize): string {
  const count = formatNumberCompact(documents, 1);
  return `${count} ${documents === 1 ? "document" : "documents"} · ${formatBytes(bytes)}`;
}

export function S3ExportTableSelector(props: {
  selection: SyncSelection;
  onChange: (selection: SyncSelection) => void;
  disabled: boolean;
}) {
  const disconnected = useDeploymentIsDisconnected();
  const { data, error, mutate } = useSWR(
    disconnected
      ? null
      : "/api/json_schemas?byComponent=true&includeExportSizes=true",
    async (...args: Parameters<typeof deploymentFetch>) => {
      const response = await deploymentFetch(...args);
      if (!response) throw new Error("Could not load tables");
      return parseExportTables(response);
    },
    { use: [deploymentAuthMiddleware] },
  );
  if (error || disconnected)
    return (
      <Callout variant="error" className="mt-0 max-w-none">
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">Could not load tables.</p>
            <p className="text-xs text-content-secondary">
              Try again to choose individual tables.
            </p>
          </div>
          <Button variant="neutral" size="sm" onClick={() => void mutate()}>
            Retry
          </Button>
        </div>
      </Callout>
    );
  if (!data)
    return (
      <p role="status" className="text-sm text-content-secondary">
        Loading tables…
      </p>
    );
  return <TableChoices {...props} tables={data} />;
}

export function TableChoices({
  selection,
  onChange,
  tables,
  disabled,
}: {
  selection: SyncSelection;
  onChange: (selection: SyncSelection) => void;
  tables: ExportTables;
  disabled: boolean;
}) {
  const [search, setSearch] = useState("");
  const entries = Object.entries(tables).sort(([a], [b]) => a.localeCompare(b));
  const visible: ExportTables = Object.fromEntries(
    entries
      .map(
        ([component, componentTables]) =>
          [
            component,
            componentTables.filter(({ name }) =>
              `${component || "App"}/${name}`
                .toLowerCase()
                .includes(search.toLowerCase()),
            ),
          ] as const,
      )
      .filter(([, componentTables]) => componentTables.length > 0),
  );
  const total = entries.reduce(
    (sum, [, componentTables]) => sum + componentTables.length,
    0,
  );
  const selected = entries.reduce(
    (sum, [component, componentTables]) =>
      sum +
      componentTables.filter(({ name }) =>
        tableIncluded(selection, component, name),
      ).length,
    0,
  );
  const selectedSize = selectedTableSize(selection, tables);
  const allNames = tableNames(tables);
  return (
    // Table and component names describe the customer's schema.
    <div className={`flex flex-col gap-3 ${REPLAY_MASK_CLASS}`}>
      <TextInput
        id="exportTableSearch"
        label="Search tables"
        placeholder="Table or component name"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span aria-live="polite">
          {`Exporting ${selected.toLocaleString()} of ${total.toLocaleString()} tables`}
          {selectedSize && ` · ${formatTableSize(selectedSize)}`}
        </span>
        <div className="flex gap-2">
          <Button
            variant="neutral"
            size="xs"
            disabled={disabled || !Object.keys(visible).length}
            onClick={() =>
              onChange(selectTables(selection, tableNames(visible), true))
            }
          >
            Select {search ? "results" : "all"}
          </Button>
          <Button
            variant="neutral"
            size="xs"
            disabled={disabled || !Object.keys(visible).length}
            onClick={() =>
              onChange(selectTables(selection, tableNames(visible), false))
            }
          >
            Deselect {search ? "results" : "all"}
          </Button>
        </div>
      </div>
      <div className="scrollbar max-h-72 overflow-y-auto rounded-sm border">
        {Object.entries(visible).map(([component, componentTables]) => {
          const names = componentTables.map(({ name }) => name);
          const count = names.filter((name) =>
            tableIncluded(selection, component, name),
          ).length;
          return (
            <Disclosure
              key={`${component}:${!!search}`}
              as="div"
              defaultOpen={!!search || component === ""}
              className="border-b last:border-b-0"
            >
              <div className="flex items-center gap-2 bg-background-tertiary pr-3">
                <DisclosureButton className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-3 text-left text-sm">
                  {({ open }) => (
                    <>
                      {open ? (
                        <ChevronDownIcon className="shrink-0" />
                      ) : (
                        <ChevronRightIcon className="shrink-0" />
                      )}
                      <span className="truncate">{component || "App"}</span>
                      <span className="text-content-secondary">
                        ({count}/{names.length})
                      </span>
                    </>
                  )}
                </DisclosureButton>
                <label className="flex shrink-0 items-center gap-1.5 text-xs text-content-secondary">
                  <Checkbox
                    aria-label={`Include new tables in ${component || "App"}`}
                    checked={newTablesIncluded(selection, component)}
                    disabled={disabled}
                    onChange={() =>
                      onChange(
                        setNewTablesIncluded(
                          selection,
                          component,
                          allNames[component] ?? [],
                          !newTablesIncluded(selection, component),
                        ),
                      )
                    }
                  />
                  Include new tables
                </label>
              </div>
              <DisclosurePanel className="flex flex-col gap-2 p-3">
                <label className="flex items-center gap-2 text-xs font-medium">
                  <Checkbox
                    aria-label={`Select all tables in ${component || "App"}`}
                    checked={
                      count === names.length
                        ? true
                        : count
                          ? "indeterminate"
                          : false
                    }
                    disabled={disabled}
                    onChange={() =>
                      onChange(
                        selectTables(
                          selection,
                          { [component]: names },
                          count !== names.length,
                        ),
                      )
                    }
                  />
                  All {search ? "matching " : ""}tables
                </label>
                {componentTables.map(({ name, size }) => (
                  <label
                    key={name}
                    className="flex min-w-0 items-center gap-2 text-sm"
                  >
                    <Checkbox
                      className="shrink-0"
                      aria-label={`${component || "App"}/${name}`}
                      checked={tableIncluded(selection, component, name)}
                      disabled={disabled}
                      onChange={() =>
                        onChange(
                          selectTables(
                            selection,
                            { [component]: [name] },
                            !tableIncluded(selection, component, name),
                          ),
                        )
                      }
                    />
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                      <span className="break-all">{name}</span>
                      <TableSizeLabel size={size} />
                    </span>
                  </label>
                ))}
              </DisclosurePanel>
            </Disclosure>
          );
        })}
        {!Object.keys(visible).length && (
          <p className="p-3 text-sm text-content-secondary">
            {total ? "No matching tables." : "No tables yet."}
          </p>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          aria-label="Include new components"
          checked={selection._other !== "excluded"}
          disabled={disabled}
          onChange={() =>
            onChange(
              setLaterComponentsIncluded(
                selection,
                allNames,
                selection._other === "excluded",
              ),
            )
          }
        />
        Include new components
      </label>
      <p className="-mt-2 pl-6 text-xs text-content-secondary">
        Applies only to components you install later.
      </p>
    </div>
  );
}

function TableSizeLabel({ size }: { size: TableSize | undefined }) {
  if (!size) return null;
  return (
    <span className="text-xs text-content-secondary tabular-nums">
      {formatTableSize(size)}
    </span>
  );
}
