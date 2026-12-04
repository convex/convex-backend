import { useBBMutation, useBBQuery } from "./api";

export function useTeamAgents(teamId: number) {
  return useBBQuery({
    path: "/teams/{team_id}/agents",
    pathParams: { team_id: teamId.toString() },
  }).data;
}

export function useLinkAgentClaim(teamId: number | undefined) {
  return useBBMutation({
    path: "/teams/{team_id}/agents/link_claim",
    pathParams: { team_id: teamId?.toString() ?? "" },
    mutateKey: "/teams/{team_id}/agents",
    mutatePathParams: { team_id: teamId?.toString() ?? "" },
    toastOnError: false,
  });
}

export function useRevokeAgent(teamId: number) {
  return useBBMutation({
    path: "/teams/{team_id}/agents/revoke",
    pathParams: { team_id: teamId.toString() },
    mutateKey: "/teams/{team_id}/agents",
    mutatePathParams: { team_id: teamId.toString() },
    successToast: "Agent revoked.",
  });
}
