import { z } from "zod";
import { SyncSelection } from "system-udfs/convex/_system/frontend/common";

export type TableChoice = "all" | "app" | "custom";

type ComponentSelection = SyncSelection[string];

const APP = "";

function excludesNoTable(value: ComponentSelection) {
  return (
    typeof value === "object" &&
    Object.values(value).every((table) => table !== "excluded")
  );
}

function followsDefault(selection: SyncSelection, value: ComponentSelection) {
  return selection._other === "excluded"
    ? value === "excluded" ||
        (typeof value === "object" &&
          Object.values(value).every((table) => table === "excluded"))
    : excludesNoTable(value);
}

export function tableChoice(selection: SyncSelection): TableChoice {
  const app = selection[APP];
  const allAppTables =
    app === undefined ? selection._other !== "excluded" : excludesNoTable(app);
  const followsChoice = Object.entries(selection).every(
    ([component, value]) =>
      component === APP ||
      component === "_other" ||
      followsDefault(selection, value),
  );
  if (!allAppTables || !followsChoice) return "custom";
  return selection._other === "excluded" ? "app" : "all";
}

function includingEveryTable(value: ComponentSelection | undefined) {
  return {
    ...Object.fromEntries(
      Object.entries(typeof value === "object" ? value : {}).filter(
        ([, table]) => typeof table === "object",
      ),
    ),
    _other: "included" as const,
  };
}

export function selectionForChoice(
  selection: SyncSelection,
  choice: Exclude<TableChoice, "custom">,
): SyncSelection {
  const next: SyncSelection = {
    _other: choice === "all" ? "included" : "excluded",
    [APP]: includingEveryTable(selection[APP]),
  };
  if (choice === "all") {
    for (const [component, value] of Object.entries(selection)) {
      if (
        component !== APP &&
        typeof value === "object" &&
        Object.values(value).some((table) => typeof table === "object")
      ) {
        next[component] = includingEveryTable(value);
      }
    }
  }
  return next;
}

export type TableNames = Record<string, string[]>;

export function tableIncluded(
  selection: SyncSelection,
  component: string,
  table: string,
): boolean {
  const tables = selection[component];
  if (tables === "excluded") return false;
  if (typeof tables !== "object") return selection._other !== "excluded";
  return Object.hasOwn(tables, table)
    ? tables[table] !== "excluded"
    : tables._other !== "excluded";
}

export function selectTables(
  selection: SyncSelection,
  tables: TableNames,
  included: boolean,
): SyncSelection {
  const next = { ...selection };
  for (const [component, names] of Object.entries(tables)) {
    const previous = selection[component];
    const defaults: Exclude<SyncSelection[string], string> =
      typeof previous === "object"
        ? previous
        : {
            _other:
              previous === "excluded"
                ? "excluded"
                : selection._other === "excluded"
                  ? "excluded"
                  : "included",
          };
    next[component] = { ...defaults };
    for (const name of names) {
      // Preserve an existing column filter when a selected table stays selected.
      next[component][name] = included
        ? typeof defaults[name] === "object"
          ? defaults[name]
          : { _other: "included" }
        : "excluded";
    }
  }
  return next;
}

export function newTablesIncluded(
  selection: SyncSelection,
  component: string,
): boolean {
  const value = selection[component];
  return typeof value === "object"
    ? value._other !== "excluded"
    : (value ?? selection._other) !== "excluded";
}

function withCurrentTablesPinned(
  selection: SyncSelection,
  component: string,
  tables: string[],
): Exclude<ComponentSelection, string> {
  const previous = selection[component];
  const pinned: Exclude<ComponentSelection, string> = {
    ...(typeof previous === "object" ? previous : {}),
    _other: newTablesIncluded(selection, component) ? "included" : "excluded",
  };
  for (const table of tables) {
    if (typeof previous !== "object" || !Object.hasOwn(previous, table)) {
      pinned[table] = tableIncluded(selection, component, table)
        ? { _other: "included" }
        : "excluded";
    }
  }
  return pinned;
}

export function setNewTablesIncluded(
  selection: SyncSelection,
  component: string,
  tables: string[],
  included: boolean,
): SyncSelection {
  return {
    ...selection,
    [component]: {
      ...withCurrentTablesPinned(selection, component, tables),
      _other: included ? "included" : "excluded",
    },
  };
}

function withCurrentComponentsPinned(
  selection: SyncSelection,
  tables: TableNames,
): SyncSelection {
  const pinned: SyncSelection = { ...selection };
  for (const component of Object.keys(tables)) {
    if (!Object.hasOwn(selection, component)) {
      pinned[component] =
        selection._other === "excluded" ? "excluded" : { _other: "included" };
    }
  }
  return pinned;
}

export function setLaterComponentsIncluded(
  selection: SyncSelection,
  tables: TableNames,
  included: boolean,
): SyncSelection {
  return {
    ...withCurrentComponentsPinned(selection, tables),
    _other: included ? "included" : "excluded",
  };
}

export type TableSize = { documents: number; bytes: number };

export type ExportTable = { name: string; size?: TableSize };

export type ExportTables = Record<string, ExportTable[]>;

export function tableNames(tables: ExportTables): TableNames {
  return Object.fromEntries(
    Object.entries(tables).map(([component, entries]) => [
      component,
      entries.map(({ name }) => name),
    ]),
  );
}

export function selectedTableSize(
  selection: SyncSelection,
  tables: ExportTables,
): TableSize | undefined {
  let known = false;
  const total = { documents: 0, bytes: 0 };
  for (const [component, entries] of Object.entries(tables)) {
    for (const { name, size } of entries) {
      if (!size) continue;
      known = true;
      if (!tableIncluded(selection, component, name)) continue;
      total.documents += size.documents;
      total.bytes += size.bytes;
    }
  }
  return known ? total : undefined;
}

const tableSchema = z
  .object({
    documentCount: z.number().optional(),
    documentSizeBytes: z.number().optional(),
  })
  .passthrough();

const jsonSchemasResponse = z.record(
  z.string(),
  z.record(z.string(), tableSchema),
);

export function parseExportTables(response: unknown): ExportTables {
  return Object.fromEntries(
    Object.entries(jsonSchemasResponse.parse(response)).map(
      ([component, schemas]) => [
        component,
        Object.entries(schemas)
          .filter(([name]) => !name.startsWith("_"))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, schema]): ExportTable => {
            const { documentCount, documentSizeBytes } = schema;
            return documentCount === undefined ||
              documentSizeBytes === undefined
              ? { name }
              : {
                  name,
                  size: { documents: documentCount, bytes: documentSizeBytes },
                };
          }),
      ],
    ),
  );
}
