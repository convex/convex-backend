import { useState } from "react";
import { TeamResponse } from "generatedApi";
import { DeletionStatus } from "elements/DisplayMenu";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { DeploymentDisplayMenu } from "./DeploymentDisplayMenu";
import {
  DeploymentList,
  DeploymentToolbar,
  useDeploymentsWithFilters,
} from "./DeploymentList";
import { DeletedDeploymentList } from "./RecentlyDeletedDeployments";

// The deleted deployments endpoint supports neither search, filters nor sort.
const NOT_AVAILABLE_FOR_DELETED =
  "Not available for recently deleted deployments.";

export function DeploymentsView({
  team,
  projectFilter,
}: {
  team: TeamResponse;
  projectFilter?: number;
}) {
  const filters = useDeploymentsWithFilters(team.id, projectFilter);
  const [status, setStatus] = useState<DeletionStatus>("live");
  const { deploymentRecovery } = useLaunchDarkly();
  const canViewDeleted = deploymentRecovery && team.managedBy !== "vercel";
  const showDeleted = canViewDeleted && status === "deleted";
  return (
    <div className="flex flex-col gap-4">
      <DeploymentToolbar
        projectFilter={projectFilter}
        filters={filters}
        disabledReason={showDeleted ? NOT_AVAILABLE_FOR_DELETED : undefined}
      >
        {canViewDeleted && (
          <DeploymentDisplayMenu
            status={showDeleted ? "deleted" : "live"}
            onStatusChange={setStatus}
          />
        )}
      </DeploymentToolbar>
      {showDeleted ? (
        <DeletedDeploymentList teamId={team.id} projectId={projectFilter} />
      ) : (
        <DeploymentList team={team} filters={filters} />
      )}
    </div>
  );
}
