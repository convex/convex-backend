import { ExternalLinkIcon, PlusIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { TextInput } from "@ui/TextInput";
import { Tooltip } from "@ui/Tooltip";
import { useGlobalLocalStorage } from "@common/lib/useGlobalLocalStorage";
import { ProjectCard } from "components/projects/ProjectCard";
import { Loading } from "@ui/Loading";
import { ProjectTagFilter } from "components/projects/ProjectTagFilter";
import {
  ProjectDisplayMenu,
  ProjectStatus,
} from "components/projects/ProjectDisplayMenu";
import { DeletedProjectGrid } from "components/projects/RecentlyDeletedProjects";
import { DeploymentsView } from "components/deployments/DeploymentsView";
import { usePaginatedProjects } from "api/projects";
import {
  useProjectsPageSize,
  PROJECT_PAGE_SIZES,
} from "hooks/useProjectsPageSize";
import { useCurrentTeam } from "api/teams";
import { ProjectDetails, TeamResponse } from "generatedApi";
import { useCreateProjectModalRequest } from "hooks/useCreateProjectModal";
import { useProjectTagFilter } from "hooks/useProjectTagFilter";
import {
  useCursorPagination,
  useSnapBackOnEmptyPage,
} from "hooks/useCursorPagination";
import { useHasCustomRolePermission } from "api/roles";
import { PROPOSED_PROJECT_RESOURCE } from "lib/permissions";
import { permissionDeniedTip } from "elements/permissionDeniedTip";
import { TEAM_RESOURCE } from "lib/permissions";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import Head from "next/head";
import { useState, useEffect } from "react";
import { useDebounce } from "react-use";
import { cn } from "@ui/cn";
import { SegmentedControl } from "@ui/SegmentedControl";
import { EmptySection } from "@common/elements/EmptySection";
import { OpenInVercel } from "components/OpenInVercel";
import { PaginationControls } from "elements/PaginationControls";
import { useRouter } from "next/router";
import { ProjectCardTarget, usePostHog } from "hooks/usePostHog";

export { getServerSideProps } from "lib/ssr";

export function TeamIndexPage() {
  const team = useCurrentTeam();
  const router = useRouter();
  const { capture } = usePostHog();

  const viewFromQuery = (router.query.view as string | undefined) ?? "projects";
  const currentView = viewFromQuery;
  const isDeploymentsView = currentView === "deployments";
  const projectFilter = router.query.projectId
    ? Number(router.query.projectId)
    : undefined;

  const handleViewChange = (view: string) => {
    if (view === "projects" || view === "deployments") {
      capture("team_landing_view_changed", { view });
    }
    const query: Record<string, string> = {};
    if (view !== "projects") {
      query.view = view;
    }
    void router.replace({ pathname: `/t/${team?.slug}`, query }, undefined, {
      shallow: true,
    });
  };

  return (
    <>
      <Head>{team && <title>{team.name} | Convex Dashboard</title>}</Head>
      <div className="h-full grow bg-background-primary p-4">
        <div className="m-auto max-w-3xl transition-all lg:max-w-5xl xl:max-w-7xl">
          <div className="flex w-full flex-col gap-2">
            {team && (
              <div className="w-full">
                <TeamContent
                  team={team}
                  isDeploymentsView={isDeploymentsView}
                  currentView={currentView}
                  onViewChange={handleViewChange}
                  projectFilter={projectFilter}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export default withAuthenticatedPage(TeamIndexPage);

// The deleted projects endpoint supports neither search nor tag filters.
const NOT_AVAILABLE_FOR_DELETED =
  "Not available for recently deleted projects.";

const VIEW_OPTIONS = [
  { label: "Projects", value: "projects" },
  { label: "Deployments", value: "deployments" },
] as const;

function TeamContent({
  team,
  isDeploymentsView,
  currentView,
  onViewChange,
  projectFilter,
}: {
  team: TeamResponse;
  isDeploymentsView: boolean;
  currentView: string;
  onViewChange: (view: string) => void;
  projectFilter?: number;
}) {
  const [projectQuery, setProjectQuery] = useState("");
  const [debouncedProjectQuery, setDebouncedProjectQuery] = useState("");
  const [showAsList, setShowAsList] = useGlobalLocalStorage(
    "showProjectsAsList",
    false,
  );

  useDebounce(
    () => {
      setDebouncedProjectQuery(projectQuery);
    },
    300,
    [projectQuery],
  );

  const [status, setStatus] = useState<ProjectStatus>("live");
  const canViewDeleted = team.managedBy !== "vercel";
  const showDeleted = canViewDeleted && status === "deleted";
  const canListTags = useHasCustomRolePermission(
    team.id,
    "team:projectTags:view",
    TEAM_RESOURCE,
    true,
  );
  const [tagsFromUrl, setSelectedTags] = useProjectTagFilter();
  // A `?tag=` in the URL filters the list only once the member is known to be
  // allowed to list tags, so a still-loading permission check doesn't apply one.
  const selectedTags = canListTags === true ? tagsFromUrl : [];

  const clearFilters = () => {
    setProjectQuery("");
    setDebouncedProjectQuery("");
    setSelectedTags([]);
  };

  return (
    <>
      <div className="mb-4 flex w-full animate-fadeInFromLoading flex-col gap-3">
        <div className="flex items-center gap-4">
          <SegmentedControl
            options={[...VIEW_OPTIONS]}
            value={currentView}
            onChange={onViewChange}
          />
          {!isDeploymentsView && <ProjectActions team={team} />}
        </div>
        {!isDeploymentsView && (
          <div className="mt-1 flex items-center gap-2">
            <Tooltip
              asChild
              tip={showDeleted ? NOT_AVAILABLE_FOR_DELETED : undefined}
            >
              <div className="min-w-52 shrink-0">
                <TextInput
                  placeholder="Search projects"
                  value={projectQuery}
                  onChange={(e) => setProjectQuery(e.target.value)}
                  type="search"
                  id="Search projects"
                  isSearchLoading={debouncedProjectQuery !== projectQuery}
                  disabled={showDeleted}
                />
              </div>
            </Tooltip>
            <ProjectTagFilter
              teamId={team.id}
              canListTags={canListTags}
              selectedTag={selectedTags[0]}
              onChangeTag={(tag) => setSelectedTags(tag ? [tag] : [])}
              disabledReason={
                showDeleted ? NOT_AVAILABLE_FOR_DELETED : undefined
              }
            />
            <ProjectDisplayMenu
              showAsList={showAsList}
              onShowAsListChange={setShowAsList}
              status={showDeleted ? "deleted" : "live"}
              onStatusChange={canViewDeleted ? setStatus : undefined}
            />
          </div>
        )}
      </div>
      {isDeploymentsView ? (
        <DeploymentsView team={team} projectFilter={projectFilter} />
      ) : showDeleted ? (
        <DeletedProjectGrid
          key={team.id}
          teamId={team.id}
          showAsList={showAsList}
        />
      ) : (
        <ProjectGrid
          team={team}
          debouncedProjectQuery={debouncedProjectQuery}
          selectedTags={selectedTags}
          onClearFilters={clearFilters}
          showAsList={showAsList}
        />
      )}
    </>
  );
}

function ProjectActions({ team }: { team: TeamResponse }) {
  const [, requestCreateProject] = useCreateProjectModalRequest();
  // Built-in admin/developer members can always create projects; custom-role
  // members need an explicit `project:create` grant.
  const canCreateCustom = useHasCustomRolePermission(
    team.id,
    "project:create",
    PROPOSED_PROJECT_RESOURCE,
    true,
  );
  const canCreate = canCreateCustom !== false;
  return (
    <div className="ml-auto flex items-center gap-2">
      {!team.managedBy && (
        <Button
          onClick={() => requestCreateProject({ team })}
          variant="neutral"
          size="sm"
          icon={<PlusIcon />}
          disabled={!canCreate}
          tip={
            !canCreate
              ? permissionDeniedTip(
                  "You do not have permission to create projects in this team.",
                  "project:create",
                )
              : undefined
          }
        >
          Create Project
        </Button>
      )}
      <OpenInVercel team={team} />
      <Button
        href="https://docs.convex.dev/tutorial"
        size="sm"
        target="_blank"
        icon={<ExternalLinkIcon />}
      >
        Start Tutorial
      </Button>
    </div>
  );
}

function ProjectGrid({
  team,
  debouncedProjectQuery,
  selectedTags,
  onClearFilters,
  showAsList,
}: {
  team: TeamResponse;
  debouncedProjectQuery: string;
  selectedTags: string[];
  onClearFilters: () => void;
  showAsList: boolean;
}) {
  const { pageSize, setPageSize } = useProjectsPageSize();
  const { capture } = usePostHog();

  const debouncedQuery = debouncedProjectQuery;
  const {
    currentCursor,
    currentPage: currentPageNumber,
    canGoPrevious,
    onNextPage,
    onPreviousPage,
    resetPagination,
  } = useCursorPagination();

  // Fetch paginated projects with debounced query
  const paginatedData = usePaginatedProjects(
    team?.id,
    {
      cursor: currentCursor,
      q: debouncedQuery.trim() || undefined,
      tags: selectedTags,
    },
    30000,
  );
  const hasFilters = !!debouncedQuery.trim() || selectedTags.length > 0;

  const trackOpen =
    (index: number) =>
    (via: "card" | "quick_link", target: ProjectCardTarget) =>
      capture("team_landing_project_opened", {
        via,
        target,
        position: (currentPageNumber - 1) * pageSize + index + 1,
        layout: showAsList ? "list" : "grid",
        hasSearchQuery: !!debouncedQuery.trim(),
        tagFilterCount: selectedTags.length,
      });

  const projects = paginatedData?.items ?? [];
  const hasMore = paginatedData?.pagination.hasMore ?? false;
  const nextCursor = paginatedData?.pagination.nextCursor;
  const isLoading = paginatedData === undefined || paginatedData.isLoadingPage;

  useSnapBackOnEmptyPage(
    { canGoPrevious, onPreviousPage },
    {
      isLoading: paginatedData?.isLoading ?? true,
      currentPageItems: paginatedData?.items,
      hasMore,
    },
  );

  const handlePageSizeChange = (newPageSize: number) => {
    setPageSize(newPageSize);
    // Reset to first page when page size changes
    resetPagination();
  };

  // A cursor only means something under the filters that produced it.
  const tagsKey = selectedTags.join(",");
  useEffect(() => {
    resetPagination();
  }, [debouncedQuery, tagsKey, resetPagination]);

  return (
    <div className="flex flex-col items-center">
      {projects.length === 0 && !isLoading && !hasMore && hasFilters && (
        <div className="my-24 flex animate-fadeInFromLoading flex-col items-center gap-2 text-content-secondary">
          There are no projects matching your filters.
          <Button variant="neutral" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        </div>
      )}
      {projects.length === 0 && !isLoading && !hasMore && !hasFilters && (
        <EmptySection
          header="Welcome to Convex!"
          sheet={false}
          body={
            <>
              <p className="text-sm">
                This team doesn't have any projects yet.{" "}
              </p>
              <p className="text-sm">Get started by following the tutorial.</p>
            </>
          }
          action={
            <Button
              href="https://docs.convex.dev/tutorial"
              target="_blank"
              icon={<ExternalLinkIcon />}
              className="mt-2"
            >
              Start Tutorial
            </Button>
          }
        />
      )}
      {isLoading ? (
        showAsList ? (
          <div className="w-full overflow-hidden rounded-xl bg-background-secondary ring-1 ring-border-transparent">
            {Array.from({ length: pageSize }, (_, i) => (
              <Loading
                key={i}
                fullHeight={false}
                className={cn("h-14 rounded-none", i > 0 && "border-t")}
              />
            ))}
          </div>
        ) : (
          <div className="grid w-full grow grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: pageSize }, (_, i) => (
              <Loading
                key={i}
                fullHeight={false}
                className="h-[111px] rounded-xl border bg-background-secondary"
              />
            ))}
          </div>
        )
      ) : showAsList ? (
        projects.length > 0 && (
          <div className="w-full overflow-hidden rounded-xl bg-background-secondary ring-1 ring-border-transparent">
            {projects.slice(0, pageSize).map((p: ProjectDetails, i: number) => (
              <div
                key={p.id}
                className={cn(
                  "first:rounded-t-xl last:rounded-b-xl",
                  i > 0 && "border-t",
                )}
              >
                <ProjectCard
                  project={p}
                  listItem
                  searchQuery={debouncedQuery}
                  onOpen={trackOpen(i)}
                />
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="grid w-full grow grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {projects.slice(0, pageSize).map((p: ProjectDetails, i: number) => (
            <ProjectCard
              key={p.id}
              project={p}
              searchQuery={debouncedQuery}
              onOpen={trackOpen(i)}
            />
          ))}
        </div>
      )}

      {/* Bottom pagination controls */}
      {(projects.length > 0 || hasMore) && (
        <div className="my-4 flex w-full justify-end">
          <PaginationControls
            showPageSize
            isCursorBasedPagination
            currentPage={currentPageNumber}
            hasMore={hasMore && !isLoading}
            pageSize={pageSize}
            onPageSizeChange={handlePageSizeChange}
            onPreviousPage={onPreviousPage}
            onNextPage={() => onNextPage(nextCursor)}
            canGoPrevious={canGoPrevious}
            pageSizeOptions={PROJECT_PAGE_SIZES}
          />
        </div>
      )}
    </div>
  );
}
