import { useQuery } from "convex/react";
import { useState, useMemo } from "react";
import udfs from "@common/udfs";
import { GenericDocument } from "convex/server";
import { SourceLocation } from "acorn";
import {
  copyTextToClipboard,
  documentHref,
  getReferencedTableName,
  toast,
} from "@common/lib/utils";
import { useNents } from "@common/lib/useNents";
import { LiteralNode } from "@common/elements/ObjectEditor/ast/types";
import url from "url";

const MAX_IDS_TO_DECORATE = 100;

export type DocumentRef = {
  doc: GenericDocument | null;
  id: string;
  loc: SourceLocation;
};

// Looks up the documents that the id literals passed to `setIds` refer to.
// `documentRefs` is undefined while the lookup is loading.
export function useDocumentRefs() {
  const [ids, setIds] = useState<LiteralNode[]>([]);

  const componentId = useNents().selectedNent?.id ?? null;
  const tableMapping = useQuery(udfs.getTableMapping.default, {
    componentId,
  });

  const uniqueIdsArg = idsToDecorate(ids, tableMapping).lookUp;

  // Lookup all documents by their ids.
  const docs = useQuery(
    udfs.listById.default,
    uniqueIdsArg.length
      ? {
          componentId,
          ids: uniqueIdsArg,
        }
      : "skip",
  );

  const documentRefs = useMemo(() => {
    if (!docs && uniqueIdsArg.length > 0) {
      return undefined;
    }
    return idsToDecorate(ids, tableMapping).decorate.map(
      (id): DocumentRef => ({
        doc: docs?.find((doc) => doc && doc._id === id.value) ?? null,
        id: id.value as string,
        loc: id.loc as SourceLocation,
      }),
    );
  }, [docs, ids, tableMapping, uniqueIdsArg.length]);

  return {
    setIds,
    docs,
    documentRefs,
    tableMapping,
    componentId,
  };
}

/**
 * Picks the ids to look up and the id literals to decorate. Only the first
 * `MAX_IDS_TO_DECORATE` unique ids that resolve to a table are looked up. Ids
 * past that cap have no result, so they stay undecorated rather than being
 * marked missing. Ids that resolve to no table are decorated as missing.
 */
export function idsToDecorate(
  ids: LiteralNode[],
  tableMapping: Record<number, string> | undefined,
): { lookUp: { id: string; tableName: string }[]; decorate: LiteralNode[] } {
  // TODO: Instead of getting the table name from the table mapping, we should infer it from a validator.
  const resolved = ids
    .map((id) => ({
      id: id.value as string,
      tableName: getReferencedTableName(tableMapping, id.value),
    }))
    .filter(
      (id): id is { id: string; tableName: string } => id.tableName !== null,
    );
  const lookUp = Array.from(
    new Map(resolved.map((arg) => [arg.id, arg])).values(),
  ).slice(0, MAX_IDS_TO_DECORATE);
  const lookedUp = new Set(lookUp.map((arg) => arg.id));
  const decorate = ids.filter(
    (id) =>
      lookedUp.has(id.value) ||
      getReferencedTableName(tableMapping, id.value) === null,
  );
  return { lookUp, decorate };
}

export function openDocument(args: {
  id: string;
  tableName: string;
  componentId: string | null;
  deploymentsURI: string;
  captureMessage: (message: string, severity: "error") => void;
}) {
  window.open(url.format(documentHref(args)), "_blank");
}

export function copyDocument(docString: string) {
  void copyTextToClipboard(docString);
  toast("success", "Document copied to clipboard.");
}
