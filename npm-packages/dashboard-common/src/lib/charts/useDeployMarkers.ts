import { format } from "date-fns";
import { useContext, useState } from "react";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";
import {
  type DeploymentAuditLogEvent,
  deploymentAuditLogActor,
  useDeploymentAuditLogs,
} from "@common/lib/useDeploymentAuditLog";

export type Deployer =
  | { kind: "loading" }
  | { kind: "member"; name: string }
  | { kind: "removedMember" }
  | { kind: "deployKey" }
  | { kind: "convex" };

export type DeployMarker = {
  /** The chart's x-axis label for the minute of the deploy. */
  time: string;
  timestamp: number;
  deployer: Deployer;
};

/** Pushes to this deployment in the last hour, for marking on metrics charts. */
export function useDeployMarkers(): DeployMarker[] | undefined {
  const { useCurrentTeam, useTeamMembers } = useContext(DeploymentInfoContext);
  const team = useCurrentTeam();
  const teamMembers = useTeamMembers(team?.id);
  // Rounded to the minute so the charts on a page, which mount within the
  // same minute, query with the same arguments and share one subscription.
  const [startDate] = useState(
    () => Math.floor(Date.now() / 60_000) * 60_000 - 3600 * 1000,
  );
  const auditLogs = useDeploymentAuditLogs(startDate, {
    actions: ["push_config", "push_config_with_components"],
  });
  return auditLogs?.map((log) => ({
    time: format(new Date(log._creationTime), "h:mm a"),
    timestamp: log._creationTime,
    deployer: deployerOf(log, teamMembers),
  }));
}

function deployerOf(
  log: DeploymentAuditLogEvent,
  teamMembers:
    | { id: number; name?: string | null; email?: string }[]
    | undefined,
): Deployer {
  switch (deploymentAuditLogActor(log)) {
    case "deployKey":
      return { kind: "deployKey" };
    case "convex":
      return { kind: "convex" };
    case "member": {
      if (teamMembers === undefined) return { kind: "loading" };
      const member = teamMembers.find((m) => BigInt(m.id) === log.member_id);
      const name = member?.name || member?.email;
      return name ? { kind: "member", name } : { kind: "removedMember" };
    }
  }
}
