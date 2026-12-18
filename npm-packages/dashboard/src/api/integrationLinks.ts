import { useBBMutation, useBBQuery } from "api/api";
import { TeamResponse } from "generatedApi";

type PendingIntegrationAuthorization = {
  sessionBinding: string;
  teamSlug: string;
};

function pendingAuthorizationKey(integration: string) {
  return `integrationAuthorization:${integration}`;
}

export function takePendingIntegrationAuthorization(
  integration: string,
): Partial<PendingIntegrationAuthorization> {
  const key = pendingAuthorizationKey(integration);
  const stored = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  try {
    return stored ? JSON.parse(stored) : {};
  } catch {
    return {};
  }
}

export function useTeamIntegrationLinks(teamId: number) {
  const { data } = useBBQuery({
    path: "/teams/{team_id}/integrations",
    pathParams: { team_id: teamId },
  });
  return data?.links;
}

export function useUnlinkIntegration(
  teamId: number,
  integration: string,
  name: string,
) {
  return useBBMutation({
    path: "/teams/{team_id}/integrations/{integration}/unlink",
    pathParams: { team_id: teamId, integration },
    mutateKey: "/teams/{team_id}/integrations",
    mutatePathParams: { team_id: teamId },
    successToast: `Scheduled disconnection for ${name}.`,
  });
}

export function useStartIntegrationAuthorization(
  team: TeamResponse,
  integration: string,
) {
  const startAuthorization = useBBMutation({
    path: "/teams/{team_id}/integrations/{integration}/start_authorization",
    pathParams: { team_id: team.id, integration },
  });
  return async () => {
    const { authorizeUrl, sessionBinding } = await startAuthorization();
    const pending: PendingIntegrationAuthorization = {
      sessionBinding,
      teamSlug: team.slug,
    };
    sessionStorage.setItem(
      pendingAuthorizationKey(integration),
      JSON.stringify(pending),
    );
    window.location.assign(authorizeUrl);
  };
}

export function useCompleteIntegrationAuthorization(integration: string) {
  return useBBMutation({
    path: "/integrations/{integration}/callback",
    pathParams: { integration },
    toastOnError: false,
  });
}
