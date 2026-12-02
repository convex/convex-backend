import { z } from "zod";
import { SyncSelection } from "system-udfs/convex/_system/frontend/common";

export function componentTablesIncluded(
  selection: SyncSelection,
): boolean | "indeterminate" {
  const included = selection._other !== "excluded";
  const overrides = Object.entries(selection).filter(
    ([component]) => component !== "" && component !== "_other",
  );
  const matchesDefault = overrides.every(([, value]) =>
    included
      ? typeof value === "object" &&
        value._other === "included" &&
        Object.keys(value).length === 1
      : value === "excluded",
  );
  return matchesDefault ? included : "indeterminate";
}

export function selectionWithComponents(
  selection: SyncSelection,
  included: boolean,
): SyncSelection {
  return {
    _other: included ? "included" : "excluded",
    // The empty component path is the app's own tables. Preserve their filters.
    "": selection[""] ?? {
      _other: selection._other === "excluded" ? "excluded" : "included",
    },
  };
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

export function includeNewTables(
  selection: SyncSelection,
  tables: TableNames,
  included: boolean,
): SyncSelection {
  const next: SyncSelection = {
    ...selection,
    _other: included ? "included" : "excluded",
  };
  for (const component of new Set([
    ...Object.keys(tables),
    ...Object.keys(selection).filter((key) => key !== "_other"),
  ])) {
    const previous = selection[component];
    next[component] = {
      ...(typeof previous === "object" ? previous : {}),
      _other: included ? "included" : "excluded",
    };
    for (const table of tables[component] ?? []) {
      if (typeof previous !== "object" || !Object.hasOwn(previous, table)) {
        next[component][table] = tableIncluded(selection, component, table)
          ? { _other: "included" }
          : "excluded";
      }
    }
  }
  return next;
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
