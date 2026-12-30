import { useRouter } from "next/router";
import { SWRConfiguration } from "swr";
import { useMemo, useEffect, useRef, useState, useCallback } from "react";
import { useDebounce } from "react-use";
import { useProjectsPageSize } from "hooks/useProjectsPageSize";
import { useAuthHeader } from "hooks/fetching";
import { useInitialData } from "hooks/useServerSideData";
import flatMap from "lodash/flatMap";
import { useCurrentTeam } from "./teams";
import type { PlatformPaginatedProjectsResponse } from "@convex-dev/platform/managementApi";
import {
  useBBMutation,
  useManagementApiInfiniteQuery,
  useManagementApiMutation,
  useManagementApiQuery,
  useMutateManagementApi,
} from "./api";
import { fillPageMiddleware } from "./fillPage";

export function useCurrentProject() {
  return useCurrentProjectWithStatus().project;
}

/**
 * The current project plus whether it's still resolving, for callers that have
 * to tell "not here yet" from "not there" — a distinction `useCurrentProject`
 * erases by returning `undefined` for both.
 */
export function useCurrentProjectWithStatus() {
  const team = useCurrentTeam();
  const { query } = useRouter();
  const { project: projectSlug } = query;
  return useProjectBySlugWithStatus(team?.id, projectSlug as string);
}

export function useProjectById(projectId: number | undefined) {
  const { data, isLoading, error } = useManagementApiQuery({
    path: "/projects/{project_id}",
    pathParams: {
      project_id: projectId ?? 0,
    },
  });
  return { project: data, isLoading, error };
}

export function useProjectBySlug(
  teamId: number | undefined,
  projectSlug: string | undefined,
) {
  return useProjectBySlugWithStatus(teamId, projectSlug).project;
}

function useProjectBySlugWithStatus(
  teamId: number | undefined,
  projectSlug: string | undefined,
) {
  const { data, error, isLoading, isValidating } = useManagementApiQuery({
    path: "/teams/{team_id_or_slug}/projects/{project_slug}",
    pathParams: {
      team_id_or_slug: teamId?.toString() || "",
      project_slug: projectSlug || "",
    },
  });
  // keepPreviousData hands back the previously viewed project while the new
  // slug loads, and keeps handing it back if that request fails. Withhold it
  // either way, since returning the wrong project races project/deployment
  // 404s -- but only report loading while a request is actually in flight.
  // Reporting the failure as loading would strand callers that wait for this to
  // settle, since the retained project never starts matching the new slug.
  const isStale =
    (data !== undefined && data.slug !== projectSlug) ||
    (error as { code?: string } | undefined)?.code === "ProjectNotFound";
  return {
    project: isStale ? undefined : data,
    isLoading: (data === undefined && isLoading) || (isStale && isValidating),
  };
}

export function usePaginatedProjects(
  teamId: number | undefined,
  options: {
    cursor?: string;
    q?: string;
    /** Projects with any of these tags. */
    tags?: string[];
    limitOverride?: number;
  },
  refreshInterval?: SWRConfiguration["refreshInterval"],
):
  | (PlatformPaginatedProjectsResponse & {
      isLoading: boolean;
      isLoadingPage: boolean;
    })
  | undefined {
  const { pageSize } = useProjectsPageSize();
  const [initialData] = useInitialData();

  const queryParams = useMemo(
    () => ({
      cursor: options.cursor,
      limit: options.limitOverride || pageSize,
      q: options.q,
      tag: options.tags?.length ? options.tags : undefined,
    }),
    [options, pageSize],
  );

  const { data, isLoading, isValidating } = useManagementApiQuery({
    path: "/teams/{team_id}/projects",
    pathParams: {
      team_id: teamId ?? 0,
    },
    queryParams,
    swrOptions: {
      refreshInterval,
      use: [fillPageMiddleware],
      // The SSR-seeded projects list is served as SWR fallback data with
      // `hasMore: false` (see lib/ssr.ts + the bigBrainAuth middleware). Always
      // revalidate on mount so the correct pagination metadata replaces that
      // seed promptly rather than waiting for a focus/interval revalidation.
      revalidateOnMount: true,
    },
  });

  if (data === undefined) {
    return undefined;
  }

  const isSeed =
    data === initialData?.[`/teams/${teamId}/projects`] &&
    !options.cursor &&
    !options.q &&
    !options.tags?.length;

  // Report loading while the mount revalidation is in flight, even though the
  // SSR seed already populated `data`, so callers don't trust its stale
  // pagination metadata.
  // `isLoadingPage` is true while the current cursor and filters have no data
  // yet, when `data` is still the previous page's.
  return {
    ...data,
    items: isSeed ? data.items.slice(0, queryParams.limit) : data.items,
    isLoading: isLoading || isValidating,
    isLoadingPage: isLoading && !isSeed,
  };
}

/**
 * Hook for infinite scroll pagination of projects with search support
 * Returns paginated projects data with loading state and pagination controls
 */
export function useInfiniteProjects(
  teamId: number,
  searchQuery: string = "",
  keepPreviousData: boolean = true,
) {
  const authHeader = useAuthHeader();
  const { pageSize } = useProjectsPageSize();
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
    "/teams/{team_id}/projects",
    (
      pageIndex: number,
      previousPageData: PlatformPaginatedProjectsResponse | null,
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
            team_id: teamId,
          },
          query: {
            limit: pageSize,
            cursor:
              pageIndex > 0 && previousPageData
                ? previousPageData.pagination.nextCursor
                : undefined,
            ...(debouncedQuery.trim() ? { q: debouncedQuery.trim() } : {}),
          },
        },
      };
    },
    {
      keepPreviousData,
    },
  );

  // Manual reset when query changes
  const prevQuery = useRef(debouncedQuery);
  useEffect(() => {
    if (prevQuery.current !== debouncedQuery) {
      prevQuery.current = debouncedQuery;
      void setSize(1);
    }
  }, [debouncedQuery, setSize]);

  const pages = useMemo(() => data?.map((page) => page.items) ?? [], [data]);
  const projects = useMemo(() => flatMap(pages), [pages]);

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
    projects,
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

/**
 * The first 100 distinct tags on the team's projects, in name order, or
 * undefined while loading. Pass an undefined `teamId` to skip the request.
 */
export function useTeamProjectTags(
  teamId: number | undefined,
): string[] | undefined {
  const { data } = useManagementApiQuery({
    path: "/teams/{team_id}/list_project_tags",
    pathParams: { team_id: teamId ?? 0 },
    queryParams: { limit: 100 },
  });
  return useMemo(() => data?.items.map((tag) => tag.name), [data]);
}

export function useCreateProject(teamId?: number) {
  const teamIdNum = teamId ?? 0;
  return useManagementApiMutation({
    path: "/teams/{team_id}/create_project",
    pathParams: { team_id: teamIdNum },
    mutateKey: "/teams/{team_id}/projects",
    mutatePathParams: { team_id: teamIdNum },
    googleAnalyticsEvent: "create_project_dash",
  });
}

export function useUpdateProject(projectId: number) {
  return useManagementApiMutation({
    path: "/projects/{project_id}",
    pathParams: {
      project_id: projectId,
    },
    successToast: "Project updated.",
    method: "patch",
  });
}

const DELETED_PROJECTS_PATH = "/teams/{team_id}/list_deleted_projects";

export function useDeletedProjects(
  teamId: number,
  cursor: string | undefined,
  limit: number,
) {
  const { data, isLoading, error } = useManagementApiQuery({
    path: DELETED_PROJECTS_PATH,
    pathParams: { team_id: teamId },
    queryParams: { cursor, limit },
    swrOptions: { keepPreviousData: false },
  });
  return { data, isLoading, hasError: Boolean(error) };
}

export function useRecoverProject(teamId: number, projectId: number) {
  const recover = useManagementApiMutation({
    path: "/teams/{team_id}/projects/{project_id}/recover",
    pathParams: { team_id: teamId, project_id: projectId },
    mutateKey: DELETED_PROJECTS_PATH,
    mutatePathParams: { team_id: teamId },
    successToast: "Project recovered.",
  });
  const mutateManagement = useMutateManagementApi();
  return useCallback(async () => {
    await recover();
    await mutateManagement([
      "/teams/{team_id}/projects",
      { params: { path: { team_id: teamId } } },
    ]);
  }, [recover, mutateManagement, teamId]);
}

export function useDeleteProject(
  teamId?: number,
  teamSlug?: string,
  projectId?: number,
  projectName?: string,
) {
  const deleteProject = useManagementApiMutation({
    path: "/projects/{project_id}/delete",
    pathParams: {
      project_id: projectId ?? 0,
    },
    mutateKey: "/teams/{team_id}/projects",
    mutatePathParams: {
      team_id: teamId ?? 0,
    },
    successToast: projectName ? `Deleted project: ${projectName}.` : undefined,
    redirectTo: teamSlug ? `/t/${teamSlug}` : "/",
  });
  const mutateManagement = useMutateManagementApi();
  return useCallback(async () => {
    const result = await deleteProject();
    await mutateManagement([
      DELETED_PROJECTS_PATH,
      { params: { path: { team_id: teamId ?? 0 } } },
    ]);
    return result;
  }, [deleteProject, mutateManagement, teamId]);
}

export function useDeleteProjects(teamId: number | undefined) {
  const deleteProjects = useBBMutation({
    path: "/delete_projects",
    pathParams: undefined,
    successToast: "Projects deleted.",
  });
  const mutateManagement = useMutateManagementApi();
  const teamIdNum = teamId ?? 0;
  return useCallback(
    async (body: { projectIds: number[] }) => {
      const result = await deleteProjects(body);
      const params = { path: { team_id: teamIdNum } };
      await Promise.all([
        mutateManagement(["/teams/{team_id}/projects", { params }]),
        mutateManagement([DELETED_PROJECTS_PATH, { params }]),
      ]);
      return result;
    },
    [deleteProjects, mutateManagement, teamIdNum],
  );
}

export function useTransferProject(
  projectId?: number,
  destinationTeamId?: number,
  originTeamId?: number,
) {
  const transfer = useBBMutation({
    path: "/projects/{project_id}/transfer",
    pathParams: {
      project_id: projectId?.toString() || "",
    },
    successToast: "Project transferred.",
  });
  const mutateManagement = useMutateManagementApi();
  return useCallback(
    async (body: { destinationTeamId: number }) => {
      const result = await transfer(body);
      // Invalidate both the destination team's list (the project now appears
      // there) and the origin team's list (it no longer belongs there).
      await Promise.all(
        [destinationTeamId, originTeamId]
          .filter((id): id is number => id !== undefined)
          .map((teamId) =>
            mutateManagement([
              "/teams/{team_id}/projects",
              { params: { path: { team_id: teamId } } },
            ] as any),
          ),
      );
      return result;
    },
    [transfer, mutateManagement, destinationTeamId, originTeamId],
  );
}
