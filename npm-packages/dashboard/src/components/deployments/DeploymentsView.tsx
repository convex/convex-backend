import { useState } from "react";
import { TeamResponse } from "generatedApi";
import { DeletionStatus } from "elements/DisplayMenu";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { DeploymentFilterBar } from "./DeploymentFilterBar";
import {
  DeploymentList,
  DeploymentToolbar,
  useDeploymentsWithFilters,
} from "./DeploymentList";
import { DeletedDeploymentList } from "./RecentlyDeletedDeployments";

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
  if (!canViewDeleted) {
    return (
      <div className="flex flex-col gap-4">
        <DeploymentToolbar projectFilter={projectFilter} filters={filters} />
        <DeploymentList team={team} filters={filters} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <DeploymentFilterBar
        filters={filters}
        projectFilter={projectFilter}
        status={status}
        onStatusChange={setStatus}
      />
      {status === "live" ? (
        <DeploymentList team={team} filters={filters} />
      ) : (
        <DeletedDeploymentList teamId={team.id} projectId={projectFilter} />
      )}
    </div>
  );
}
