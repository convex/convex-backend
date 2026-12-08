import { useBBMutation } from "api/api";

export function integrationSessionBindingKey(integration: string) {
  return `integrationSessionBinding:${integration}`;
}

export function useStartIntegrationAuthorization(
  teamId: number,
  integration: string,
) {
  const startAuthorization = useBBMutation({
    path: "/teams/{team_id}/integrations/{integration}/start_authorization",
    pathParams: { team_id: teamId, integration },
  });
  return async () => {
    const { authorizeUrl, sessionBinding } = await startAuthorization();
    sessionStorage.setItem(
      integrationSessionBindingKey(integration),
      sessionBinding,
    );
    window.location.assign(authorizeUrl);
  };
}
