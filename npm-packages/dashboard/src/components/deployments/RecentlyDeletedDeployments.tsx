import { useState } from "react";
import { CounterClockwiseClockIcon, TrashIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { LoadingLogo } from "@ui/Loading";
import { Tooltip } from "@ui/Tooltip";
import { cn } from "@ui/cn";
import { EmptySection } from "@common/elements/EmptySection";
import { TimestampDistance } from "@common/elements/TimestampDistance";
import { deploymentTypeColorClasses } from "@common/lib/deploymentTypeColorClasses";
import { useDeletedDeployments, useRecoverDeployment } from "api/deployments";
import { useProjectById } from "api/projects";
import {
  useHasCustomRolePermission,
  useHasProjectAdminPermissions,
} from "api/roles";
import { PaginationControls } from "elements/PaginationControls";
import { permissionDeniedTip } from "elements/permissionDeniedTip";
import type {
  DeletedDeployment,
  ProjectResponse,
} from "@convex-dev/platform/managementApi";
import {
  useCursorPagination,
  useSnapBackOnEmptyPage,
} from "hooks/useCursorPagination";
import {
  DEPLOYMENT_PAGE_SIZES,
  useDeploymentsPageSize,
} from "hooks/useDeploymentsPageSize";
import { deploymentResource } from "lib/permissions";
import { DeploymentTypeIcon, deploymentTypeLabel } from "./DeploymentRow";

const unrecoverableTips: Record<
  NonNullable<DeletedDeployment["unrecoverableReason"]>,
  string
> = {
  previewDeployment: "Preview deployments can't be recovered.",
  vercelManagedTeam: "Deployments in Vercel-managed teams can't be recovered.",
};

export function DeletedDeploymentList({
  teamId,
  projectId,
}: {
  teamId: number;
  // The deleted deployments endpoint lists one project at a time.
  projectId: number | undefined;
}) {
  if (projectId === undefined) {
    return (
      <div className="my-16">
        <EmptySection
          Icon={TrashIcon}
          header="Select a project"
          body="Recently deleted deployments are listed one project at a time. Choose a project in the filter above."
          sheet={false}
        />
      </div>
    );
  }
  return (
    <DeletedDeploymentsOfProject
      key={projectId}
      teamId={teamId}
      projectId={projectId}
    />
  );
}

function DeletedDeploymentsOfProject({
  teamId,
  projectId,
}: {
  teamId: number;
  projectId: number;
}) {
  const { pageSize, setPageSize } = useDeploymentsPageSize();
  const pagination = useCursorPagination();
  const { data, isLoading, hasError } = useDeletedDeployments(
    projectId,
    pagination.currentCursor,
    pageSize,
  );
  const { project } = useProjectById(projectId);
  const [deploymentToRecover, setDeploymentToRecover] =
    useState<DeletedDeployment>();
  const items = data?.items ?? [];
  const hasMore = data?.pagination.hasMore ?? false;
  useSnapBackOnEmptyPage(pagination, {
    isLoading,
    currentPageItems: data?.items,
    hasMore,
  });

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
            Unable to load deleted deployments.
          </p>
        ) : (
          <div className="my-16">
            <EmptySection
              Icon={TrashIcon}
              header="No recently deleted deployments"
              body="Deployments deleted from this project in the last 7 days show up here. After 7 days, they're no longer recoverable."
              sheet={false}
            />
          </div>
        ))}
      {items.length > 0 && (
        <div className="w-full divide-y overflow-hidden rounded-xl bg-background-secondary ring-1 ring-border-transparent">
          {items.map((deployment) => (
            <DeletedDeploymentRow
              key={deployment.id}
              teamId={teamId}
              project={project}
              deployment={deployment}
              onRecover={() => setDeploymentToRecover(deployment)}
            />
          ))}
        </div>
      )}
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
            pageSizeOptions={DEPLOYMENT_PAGE_SIZES}
          />
        </div>
      )}
      {deploymentToRecover && (
        <RecoverDeploymentDialog
          teamId={teamId}
          projectId={projectId}
          deployment={deploymentToRecover}
          onClose={() => setDeploymentToRecover(undefined)}
        />
      )}
    </div>
  );
}

// Mirrors `DeploymentRow`'s layout, with the deletion time where the deploy
// and creation times go and a Recover button at the end.
function DeletedDeploymentRow({
  teamId,
  project,
  deployment,
  onRecover,
}: {
  teamId: number;
  project: ProjectResponse | undefined;
  deployment: DeletedDeployment;
  onRecover: () => void;
}) {
  const isProjectAdmin = useHasProjectAdminPermissions(project?.id);
  // Like deletion: built-in developers can recover non-prod deployments, and
  // custom-role members need an explicit `deployment:recover` grant.
  const canRecoverCustom = useHasCustomRolePermission(
    teamId,
    "deployment:recover",
    project &&
      deploymentResource(project, {
        id: deployment.id,
        deploymentType: deployment.deploymentType,
        creator: deployment.creator ?? null,
      }),
    deployment.deploymentType !== "prod",
  );
  const disabledTip = deployment.unrecoverableReason
    ? unrecoverableTips[deployment.unrecoverableReason]
    : isProjectAdmin || canRecoverCustom === true
      ? undefined
      : permissionDeniedTip(
          "You do not have permission to recover this deployment.",
          "deployment:recover",
        );

  return (
    <div className="flex animate-fadeInFromLoading items-center gap-3 bg-background-secondary py-2 pr-3 pl-4">
      <Tooltip
        tip={deploymentTypeLabel(deployment.deploymentType)}
        aria-label={deploymentTypeLabel(deployment.deploymentType)}
      >
        <div
          className={cn(
            "inline-flex shrink-0 items-center justify-center rounded-full p-1",
            deploymentTypeColorClasses(deployment.deploymentType),
          )}
        >
          <DeploymentTypeIcon deploymentType={deployment.deploymentType} />
        </div>
      </Tooltip>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-semibold text-content-primary">
          {deployment.reference}
        </span>
        <span className="truncate text-xs text-content-secondary">
          {deployment.name}
        </span>
      </div>
      <div className="hidden shrink-0 text-xs sm:block">
        <TimestampDistance
          date={new Date(deployment.deletedAt)}
          className="text-content-secondary"
          prefix="Deleted"
        />
      </div>
      <Button
        variant="neutral"
        size="xs"
        icon={<CounterClockwiseClockIcon />}
        onClick={onRecover}
        disabled={disabledTip !== undefined}
        tip={disabledTip}
      >
        Recover
      </Button>
    </div>
  );
}

function RecoverDeploymentDialog({
  teamId,
  projectId,
  deployment,
  onClose,
}: {
  teamId: number;
  projectId: number;
  deployment: DeletedDeployment;
  onClose: () => void;
}) {
  const recover = useRecoverDeployment(teamId, projectId, deployment.name);
  return (
    <ConfirmationDialog
      variant="primary"
      confirmText="Recover"
      dialogTitle={`Recover ${deployment.reference}?`}
      dialogBody={
        <>
          <p>This recovers the deployment and its data.</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              Recovery does not recover custom domains, so you will have to
              reconfigure them.
            </li>
            <li>
              Recovery fails if another deployment now uses this reference. If
              you want to recover it, please rename the other deployment.
            </li>
          </ul>
        </>
      }
      onConfirm={recover}
      onClose={onClose}
    />
  );
}
