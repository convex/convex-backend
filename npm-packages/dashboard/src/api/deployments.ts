import { useRouter } from "next/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebounce } from "react-use";
import flatMap from "lodash/flatMap";
import { useInitialData } from "hooks/useServerSideData";
import { reportHttpError, useAuthHeader } from "hooks/fetching";
import type {
  PaginatedDeploymentsResponse,
  PlatformDeploymentResponse,
} from "@convex-dev/platform/managementApi";
import type { RegionName } from "generatedApi";
import { toast } from "@common/lib/utils";
import { useCurrentProject } from "./projects";
import { useProfile } from "./profile";
import {
  useManagementApiInfiniteQuery,
  useManagementApiMutation,
  useManagementApiQuery,
  useMutateManagementApi,
} from "./api";
import { fillPageMiddleware } from "./fillPage";
import { useDeploymentsPageSize } from "hooks/useDeploymentsPageSize";

function useDeploymentsQuery(projectId?: number) {
  const [initialData] = useInitialData();
  // The server-rendered snapshot only holds the lists of the first page of
  // projects. SWR treats a key that turns non-null as an initial mount, so a
  // project without a snapshot list has to fetch on mount or it waits for the
  // next refresh.
  const hasInitialList =
    initialData?.[`/projects/${projectId}/list_deployments`] !== undefined;
  return useManagementApiQuery({
    path: "/projects/{project_id}/list_deployments",
    pathParams: {
      project_id: projectId || 0,
    },
    queryParams: {
      includeLocal: true,
    },
    swrOptions: {
      revalidateOnMount: !hasInitialList,
      refreshInterval: 30 * 1000,
      keepPreviousData: false,
    },
  });
}

export function useDeployments(projectId?: number) {
  const { data, isLoading } = useDeploymentsQuery(projectId);
  return { deployments: data, isLoading };
}

/**
 * Fetches the project's deployments list, bypassing the `initialData`
 * snapshot, and resolves to the fetched list.
 */
export function useRefreshDeployments(projectId?: number) {
  return useDeploymentsQuery(projectId).mutate;
}

/**
 * Finds `deploymentName` in the project's deployments list. The list can be the
 * session's first server-rendered snapshot, which misses deployments created
 * since, so a name the list doesn't have is looked up before it counts as
 * missing.
 */
export function useProjectDeployment(
  projectId: number | undefined,
  deploymentName: string | undefined,
) {
  const { deployments, isLoading: isListLoading } = useDeployments(projectId);
  const listedDeployment =
    deploymentName === undefined
      ? undefined
      : deployments?.find((d) => d.name === deploymentName);
  const isMissingFromList =
    deploymentName !== undefined &&
    deployments !== undefined &&
    listedDeployment === undefined;
  const {
    deployment: lookedUp,
    notFound,
    error,
  } = useDeploymentByName(isMissingFromList ? deploymentName : undefined);
  const isLookupAnswered =
    isMissingFromList && lookedUp?.name === deploymentName;
  const lookedUpDeployment =
    isLookupAnswered && lookedUp?.projectId === projectId
      ? lookedUp
      : undefined;
  return {
    deployment: listedDeployment ?? lookedUpDeployment,
    // A deployment of another project doesn't belong under this route either.
    isMissing:
      isMissingFromList &&
      (notFound || (isLookupAnswered && lookedUpDeployment === undefined)),
    isLoading:
      isListLoading ||
      (isMissingFromList && !isLookupAnswered && error === undefined),
  };
}

export function useCurrentDeployment() {
  const project = useCurrentProject();
  const { push, query } = useRouter();
  const deploymentName =
    typeof query.deploymentName === "string" ? query.deploymentName : undefined;
  const { deployment, isMissing } = useProjectDeployment(
    project?.id,
    deploymentName,
  );
  const projectSlug =
    typeof query.project === "string" ? query.project : undefined;

  if (isMissing) {
    if (projectSlug && typeof window !== "undefined") {
      const key = `/lastViewedDeploymentForProject/${projectSlug}`;
      const lastViewedDeploymentForProject = window.localStorage.getItem(key);
      if (lastViewedDeploymentForProject === deploymentName) {
        window.localStorage.removeItem(key);
      }
    }
    void push("/404");
  }

  return deployment;
}

/**
 * The deployment that the `/production` and `/development` pages lead to: the
 * project's default prod deployment, or the member's own default dev
 * deployment.
 */
export function findDefaultDeployment(
  deployments: PlatformDeploymentResponse[],
  deploymentType: "prod" | "dev",
  memberId: number | undefined,
) {
  return deployments.find(
    (d) =>
      d.kind === "cloud" &&
      d.deploymentType === deploymentType &&
      d.isDefault &&
      (deploymentType === "prod" || d.creator === memberId),
  );
}

export function isNotAllowedError(error: unknown) {
  return (error as { code?: string } | null)?.code === "NotAllowed";
}

/**
 * Creates the default deployment of `deploymentType` and resolves to its name.
 * If Big Brain already has one, resolves to the existing deployment's name
 * instead: the dashboard's deployments list can predate a deployment created
 * elsewhere (e.g. by `npx convex dev`), so the provision pages can offer to
 * create a deployment that exists.
 */
export function useProvisionDefaultDeployment(
  projectId: number | undefined,
  deploymentType: "prod" | "dev",
) {
  const provisionDeployment = useManagementApiMutation({
    path: "/projects/{project_id}/create_deployment",
    pathParams: {
      project_id: projectId ?? 0,
    },
    mutateKey: `/projects/{project_id}/list_deployments`,
    mutatePathParams: {
      project_id: projectId ?? 0,
    },
    toastOnError: false,
    reportOnError: false,
  });
  const refreshDeployments = useRefreshDeployments(projectId);
  const member = useProfile();

  return useCallback(
    async (region: RegionName): Promise<string> => {
      try {
        const { name } = await provisionDeployment({
          type: deploymentType,
          region,
        });
        return name;
      } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        if (code === "DeploymentAlreadyExists") {
          const existing = findDefaultDeployment(
            (await refreshDeployments()) ?? [],
            deploymentType,
            member?.id,
          );
          if (existing) {
            return existing.name;
          }
        }
        if (isNotAllowedError(error)) {
          throw error;
        }
        reportHttpError(
          "POST",
          "/projects/{project_id}/create_deployment",
          error as { code: string; message: string },
        );
        toast("error", message, message);
        throw error;
      }
    },
    [provisionDeployment, deploymentType, refreshDeployments, member?.id],
  );
}

export function useModifyDeploymentSettings({
  deploymentName,
  projectId,
}: {
  deploymentName: string | undefined;
  projectId: number | undefined;
}) {
  return useManagementApiMutation({
    path: "/deployments/{deployment_name}",
    pathParams: {
      deployment_name: deploymentName ?? "",
    },
    method: "patch",
    mutateKey: `/projects/{project_id}/list_deployments`,
    mutatePathParams: {
      project_id: projectId ?? 0,
    },
    successToast: "Deployment settings updated successfully",
  });
}

export function useDeploymentRegions(teamId: number | undefined) {
  const { data, isLoading } = useManagementApiQuery({
    path: "/teams/{team_id}/list_deployment_regions",
    pathParams: {
      team_id: teamId?.toString() || "",
    },
    swrOptions: {
      isPaused: () => teamId === undefined,
    },
  });

  return { regions: data?.items, isLoading };
}

/**
 * `notFound` is set when Big Brain says the deployment doesn't exist: it was
 * deleted, or the member can't view it (Big Brain answers both the same way).
 */
export function useDeploymentByName(deploymentName?: string) {
  const { data: deployment, error } = useManagementApiQuery({
    path: "/deployments/{deployment_name}",
    pathParams: {
      deployment_name: deploymentName || "",
    },
  });

  const notFound =
    (error as { code?: string } | undefined)?.code === "DeploymentNotFound";
  return { deployment, notFound, error };
}

export function useDeleteDeployment(
  projectId: number,
  deploymentName: string,
  settingsUrl: string,
) {
  const deleteDeployment = useManagementApiMutation({
    path: "/deployments/{deployment_name}/delete",
    method: "post",
    pathParams: { deployment_name: deploymentName || "" },
    mutateKey: `/projects/{project_id}/list_deployments`,
    mutatePathParams: { project_id: projectId },
    successToast: "Deleted deployment.",
    redirectTo: settingsUrl,
  });

  return deleteDeployment;
}

const DELETED_DEPLOYMENTS_PATH =
  "/projects/{project_id}/list_deleted_deployments";

export function useDeletedDeployments(
  projectId: number,
  cursor: string | undefined,
  limit: number,
) {
  const { data, isLoading, error } = useManagementApiQuery({
    path: DELETED_DEPLOYMENTS_PATH,
    pathParams: { project_id: projectId },
    queryParams: { cursor, limit },
    swrOptions: { keepPreviousData: false },
  });
  return { data, isLoading, hasError: Boolean(error) };
}

export function useRecoverDeployment(
  teamId: number,
  projectId: number,
  deploymentName: string,
) {
  const recover = useManagementApiMutation({
    path: "/teams/{team_id}/deployments/{deployment_name}/recover",
    pathParams: { team_id: teamId, deployment_name: deploymentName },
    mutateKey: DELETED_DEPLOYMENTS_PATH,
    mutatePathParams: { project_id: projectId },
    successToast: "Deployment recovered.",
  });
  const mutateManagement = useMutateManagementApi();
  return useCallback(async () => {
    await recover();
    await Promise.all([
      mutateManagement([
        "/projects/{project_id}/list_deployments",
        { params: { path: { project_id: projectId } } },
      ]),
      // The Deployments page caches this list per filter, search, and page;
      // matching on the team alone refreshes all of them.
      mutateManagement([
        "/teams/{team_id}/list_deployments",
        { params: { path: { team_id: teamId } } },
      ]),
    ]);
  }, [recover, mutateManagement, projectId, teamId]);
}

export function useTransferDeployment(deploymentName: string) {
  return useManagementApiMutation({
    path: "/deployments/{deployment_name}/transfer",
    method: "post",
    pathParams: { deployment_name: deploymentName },
    successToast: "Deployment transferred.",
  });
}

export function usePaginatedDeployments(
  teamId: number | undefined,
  options: {
    cursor?: string;
    sortBy?: string;
    sortOrder?: string;
    deploymentType?: string;
    q?: string;
    projectId?: number;
    creator?: number;
    isDefault?: boolean;
    keepPreviousData?: boolean;
  },
  refreshInterval?: number,
) {
  const { pageSize } = useDeploymentsPageSize();

  const {
    cursor,
    sortBy,
    sortOrder,
    deploymentType,
    q,
    projectId,
    creator,
    isDefault,
    keepPreviousData,
  } = options;

  // Note: the OpenAPI spec uses snake_case names, but the Rust handler has
  // #[serde(rename_all = "camelCase")] so it actually expects camelCase params.
  const queryParams = useMemo(
    () => ({
      cursor,
      limit: pageSize,
      sortBy,
      sortOrder,
      deploymentType,
      q,
      projectId,
      creator,
      isDefault,
    }),
    [
      cursor,
      pageSize,
      sortBy,
      sortOrder,
      deploymentType,
      q,
      projectId,
      creator,
      isDefault,
    ],
  );

  const { data, isLoading } = useManagementApiQuery({
    path: "/teams/{team_id}/list_deployments",
    pathParams: {
      team_id: teamId ?? 0,
    },
    queryParams,
    swrOptions: {
      refreshInterval,
      keepPreviousData,
      use: [fillPageMiddleware],
    },
  });

  if (data === undefined) {
    return undefined;
  }

  return { ...data, isLoading };
}

export function useInfiniteDeployments(
  teamId: number | undefined,
  searchQuery: string = "",
  options: {
    projectId?: number;
    keepPreviousData?: boolean;
  } = {},
) {
  const authHeader = useAuthHeader();
  const { pageSize } = useDeploymentsPageSize();
  const { projectId, keepPreviousData = true } = options;
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // Debounce search query (300ms delay)
  useDebounce(
    () => {
      setDebouncedQuery(searchQuery);
    },
    300,
    [searchQuery],
  );

  const { data, isLoading, size, setSize } = useManagementApiInfiniteQuery(
    "/teams/{team_id}/list_deployments",
    (
      pageIndex: number,
      previousPageData: PaginatedDeploymentsResponse | null,
    ): any => {
      // Stop if we've reached the end (but allow first page)
      if (
        pageIndex > 0 &&
        previousPageData &&
        !previousPageData.pagination.hasMore
      ) {
        return null;
      }

      return {
        headers: {
          Authorization: authHeader,
          "Convex-Client": "dashboard-0.0.0",
        },
        params: {
          path: {
            team_id: teamId ?? 0,
          },
          // The OpenAPI spec names these snake_case, but the Rust handler is
          // #[serde(rename_all = "camelCase")], so send camelCase.
          query: {
            limit: pageSize,
            cursor:
              pageIndex > 0 && previousPageData
                ? previousPageData.pagination.nextCursor
                : undefined,
            ...(projectId !== undefined ? { projectId } : {}),
            ...(debouncedQuery.trim() ? { q: debouncedQuery.trim() } : {}),
          },
        },
      };
    },
    {
      keepPreviousData,
    },
  );

  // Manual reset when the query or scoped project changes
  const prevKey = useRef(`${debouncedQuery}:${projectId ?? ""}`);
  useEffect(() => {
    const key = `${debouncedQuery}:${projectId ?? ""}`;
    if (prevKey.current !== key) {
      prevKey.current = key;
      void setSize(1);
    }
  }, [debouncedQuery, projectId, setSize]);

  const pages = useMemo(() => data?.map((page) => page.items) ?? [], [data]);
  const deployments = useMemo(() => flatMap(pages), [pages]);

  const hasMore = data?.[data.length - 1]?.pagination.hasMore ?? false;

  // isLoading is only true when the first page is loading
  // (see https://swr.vercel.app/examples/infinite-loading)
  const isLoadingMore =
    isLoading || (size > 0 && data && typeof data[size - 1] === "undefined");

  const loadMore = useCallback(() => {
    if (hasMore && !isLoadingMore) {
      void setSize((prevSize) => prevSize + 1);
    }
  }, [hasMore, isLoadingMore, setSize]);

  return {
    deployments,
    // The raw pages, for callers that transform each page separately.
    pages,
    isLoading,
    isLoadingMore,
    hasMore,
    loadMore,
    debouncedQuery,
    pageSize,
  };
}
