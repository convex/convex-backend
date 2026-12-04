import { useState } from "react";
import { CounterClockwiseClockIcon, TrashIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { LoadingLogo } from "@ui/Loading";
import { cn } from "@ui/cn";
import { EmptySection } from "@common/elements/EmptySection";
import { TimestampDistance } from "@common/elements/TimestampDistance";
import { useDeletedProjects, useRecoverProject } from "api/projects";
import { useIsCurrentMemberTeamAdmin } from "api/roles";
import { PaginationControls } from "elements/PaginationControls";
import type { DeletedProject } from "@convex-dev/platform/managementApi";
import {
  useCursorPagination,
  useSnapBackOnEmptyPage,
} from "hooks/useCursorPagination";
import {
  PROJECT_PAGE_SIZES,
  useProjectsPageSize,
} from "hooks/useProjectsPageSize";

export function DeletedProjectGrid({
  teamId,
  showAsList,
}: {
  teamId: number;
  showAsList: boolean;
}) {
  const { pageSize, setPageSize } = useProjectsPageSize();
  const pagination = useCursorPagination();
  const { data, isLoading, hasError } = useDeletedProjects(
    teamId,
    pagination.currentCursor,
    pageSize,
  );
  const canRecover = useIsCurrentMemberTeamAdmin();
  const [projectToRecover, setProjectToRecover] = useState<DeletedProject>();
  const items = data?.items ?? [];
  const hasMore = data?.pagination.hasMore ?? false;
  useSnapBackOnEmptyPage(pagination, {
    isLoading,
    currentPageItems: data?.items,
    hasMore,
  });

  const cards = items.map((project) => (
    <DeletedProjectCard
      key={project.id}
      project={project}
      listItem={showAsList}
      onRecover={canRecover ? () => setProjectToRecover(project) : undefined}
    />
  ));

  return (
    <div className="flex flex-col items-center">
      {items.length === 0 &&
        (isLoading ? (
          <div className="my-24">
            <LoadingLogo />
          </div>
        ) : hasError ? (
          <p
            role="status"
            className="my-24 animate-fadeInFromLoading text-content-secondary"
          >
            Unable to load deleted projects.
          </p>
        ) : (
          <div className="my-16">
            <EmptySection
              Icon={TrashIcon}
              header="No recently deleted projects"
              body="Projects deleted in the last 7 days show up here. After 7 days, they're no longer recoverable."
              sheet={false}
            />
          </div>
        ))}
      {items.length > 0 &&
        (showAsList ? (
          <div className="w-full divide-y overflow-hidden rounded-xl bg-background-secondary ring-1 ring-border-transparent">
            {cards}
          </div>
        ) : (
          <div className="grid w-full grow grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {cards}
          </div>
        ))}
      {(items.length > 0 || pagination.canGoPrevious) && (
        <div className="my-4 flex w-full justify-end">
          <PaginationControls
            showPageSize
            isCursorBasedPagination
            currentPage={pagination.currentPage}
            hasMore={hasMore}
            pageSize={pageSize}
            onPageSizeChange={(size) => {
              setPageSize(size);
              pagination.resetPagination();
            }}
            onPreviousPage={pagination.onPreviousPage}
            onNextPage={() =>
              pagination.onNextPage(data?.pagination.nextCursor)
            }
            canGoPrevious={pagination.canGoPrevious}
            pageSizeOptions={PROJECT_PAGE_SIZES}
          />
        </div>
      )}
      {projectToRecover && (
        <RecoverProjectDialog
          teamId={teamId}
          project={projectToRecover}
          onClose={() => setProjectToRecover(undefined)}
        />
      )}
    </div>
  );
}

// Mirrors `ProjectCard`'s layout, with the deletion time where the creation
// time goes and a Recover button in place of the deployment links.
function DeletedProjectCard({
  project,
  listItem,
  onRecover,
}: {
  project: DeletedProject;
  listItem: boolean;
  onRecover?: () => void;
}) {
  const identity = (
    <div className="min-w-0 flex-1 basis-0">
      <div
        className={cn(
          "truncate text-sm",
          project.name
            ? "font-semibold text-content-primary"
            : "font-medium text-content-secondary",
        )}
      >
        {project.name || "Untitled Project"}
      </div>
      <div className="truncate text-xs text-content-secondary">
        {project.slug}
      </div>
    </div>
  );
  const deleted = (
    <TimestampDistance
      date={new Date(project.deletedAt)}
      className="truncate text-content-tertiary"
      prefix="Deleted"
    />
  );
  const recover = onRecover && (
    <Button
      variant="neutral"
      size="xs"
      icon={<CounterClockwiseClockIcon />}
      onClick={onRecover}
    >
      Recover
    </Button>
  );

  if (listItem) {
    return (
      <div className="flex animate-fadeInFromLoading items-center gap-4 bg-background-secondary py-2.5 pr-3 pl-4">
        {identity}
        <div className="hidden w-36 shrink-0 justify-end sm:flex">
          {deleted}
        </div>
        {recover}
      </div>
    );
  }

  return (
    <div className="flex animate-fadeInFromLoading flex-col rounded-xl border">
      <div
        className={cn(
          "flex flex-1 items-start gap-2 bg-background-secondary px-4 py-3.5",
          recover ? "rounded-t-[inherit]" : "rounded-[inherit]",
        )}
      >
        {identity}
        <div className="flex h-6 shrink-0 items-center">{deleted}</div>
      </div>
      {recover && (
        <div className="flex min-h-11 items-center gap-2 rounded-b-[inherit] border-t bg-background-secondary/70 px-4 py-2.5">
          {recover}
        </div>
      )}
    </div>
  );
}

function RecoverProjectDialog({
  teamId,
  project,
  onClose,
}: {
  teamId: number;
  project: DeletedProject;
  onClose: () => void;
}) {
  const recover = useRecoverProject(teamId, project.id);
  return (
    <ConfirmationDialog
      variant="primary"
      confirmText="Recover"
      dialogTitle={`Recover ${project.name}?`}
      dialogBody="This recovers the project and its deployments. Recovery excludes custom domains and preview deployments."
      onConfirm={recover}
      onClose={onClose}
    />
  );
}
