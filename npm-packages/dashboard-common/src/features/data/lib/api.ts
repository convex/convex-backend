import { useContext } from "react";
import { useDeploymentUrl, useAdminKey } from "@common/lib/deploymentApi";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";

export function useDeleteTables(): (
  tableNames: string[],
  componentId: string | null,
) => Promise<{ success: false; error: string } | { success: true }> {
  const deploymentUrl = useDeploymentUrl();
  const adminKey = useAdminKey();
  const { reportHttpError } = useContext(DeploymentInfoContext);

  return async (tableNames: string[], componentId: string | null) => {
    const body = JSON.stringify({ tableNames, componentId });
    const res = await fetch(`${deploymentUrl}/api/delete_tables`, {
      method: "POST",
      headers: {
        Authorization: `Convex ${adminKey}`,
        "Content-Type": "application/json",
      },
      body,
    });
    if (res.status !== 200) {
      const err = await res.json();
      reportHttpError("POST", res.url, err);
      return { success: false, error: err.message };
    }
    return { success: true };
  };
}

// Clears root component tables by swapping each for an empty table, so the
// cost doesn't grow with the number of documents.
export function useClearTables(): (
  tableNames: string[],
) => Promise<{ success: false; error: string } | { success: true }> {
  const deploymentUrl = useDeploymentUrl();
  const adminKey = useAdminKey();
  const { reportHttpError } = useContext(DeploymentInfoContext);

  return async (tableNames: string[]) => {
    const body = JSON.stringify({ tableNames });
    const res = await fetch(
      `${deploymentUrl}/api/streaming_import/clear_tables`,
      {
        method: "PUT",
        headers: {
          Authorization: `Convex ${adminKey}`,
          "Content-Type": "application/json",
        },
        body,
      },
    );
    if (res.status !== 200) {
      const err = await res.json();
      reportHttpError("PUT", res.url, err);
      return { success: false, error: err.message };
    }
    return { success: true };
  };
}

export type Index = {
  table?: string;
  name: string;
  staged?: boolean;
  fields:
    | string[]
    | {
        searchField: string;
        filterFields: string[];
      }
    | {
        vectorField: string;
        filterFields: string[];
        dimensions: number;
      };
  backfill: {
    state: "backfilling" | "backfilled" | "done";
    stats?: {
      numDocsIndexed: number;
      totalDocs: number | null;
    };
  };
};
