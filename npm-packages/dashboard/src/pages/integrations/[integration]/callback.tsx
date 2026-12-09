import { Button } from "@ui/Button";
import { LoadingLogo } from "@ui/Loading";
import { Sheet } from "@ui/Sheet";
import { toast } from "@common/lib/utils";
import {
  takePendingIntegrationAuthorization,
  useCompleteIntegrationAuthorization,
} from "api/integrationLinks";
import {
  INTEGRATION_LINKS,
  isIntegrationLinkSlug,
} from "components/teamSettings/integrations/IntegrationLinkCard";
import { LoginLayout } from "layouts/LoginLayout";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { useRouter } from "next/router";
import Custom404 from "pages/404";
import { useEffect, useRef, useState } from "react";

export { getServerSideProps } from "lib/ssr";

function queryParam(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

function IntegrationCallback() {
  const router = useRouter();
  const integration = queryParam(router.query.integration) ?? "";
  const isKnownIntegration = isIntegrationLinkSlug(integration);
  const name = isKnownIntegration
    ? INTEGRATION_LINKS[integration].name
    : integration;
  const completeAuthorization =
    useCompleteIntegrationAuthorization(integration);
  const didRequest = useRef(false);
  const [error, setError] = useState<{ message: string; teamSlug?: string }>();

  useEffect(() => {
    if (!isKnownIntegration || didRequest.current) {
      return;
    }
    didRequest.current = true;

    const code = queryParam(router.query.code);
    const state = queryParam(router.query.state);
    const oauthError = queryParam(router.query.error);
    const { sessionBinding, teamSlug } =
      takePendingIntegrationAuthorization(integration);

    if (oauthError) {
      setError({
        message:
          oauthError === "access_denied"
            ? `${name} wasn't connected because access was denied.`
            : `${name} couldn't be connected: ${
                queryParam(router.query.error_description) ?? oauthError
              }`,
        teamSlug,
      });
      return;
    }
    if (!code || !state || !sessionBinding) {
      setError({
        message: `This ${name} connection can't be completed. Start it again from your team's Integrations settings.`,
        teamSlug,
      });
      return;
    }

    void (async () => {
      try {
        const { teamSlug: connectedTeamSlug, accountName } =
          await completeAuthorization({ code, state, sessionBinding });
        toast("success", `Connected ${name} to ${accountName}.`);
        await router.replace(`/t/${connectedTeamSlug}/settings/integrations`);
      } catch (e: any) {
        setError({
          message: e?.message ?? `${name} couldn't be connected.`,
          teamSlug,
        });
      }
    })();
  }, [completeAuthorization, integration, isKnownIntegration, name, router]);

  if (!isKnownIntegration) {
    return <Custom404 />;
  }

  return (
    <LoginLayout>
      {error ? (
        <Sheet className="flex max-w-prose flex-col gap-6">
          <span role="alert" className="text-content-primary">
            {error.message}
          </span>
          <div>
            {error.teamSlug ? (
              <Button
                href={`/t/${error.teamSlug}/settings/integrations`}
                variant="neutral"
              >
                Configure team integrations
              </Button>
            ) : (
              <Button href="/" variant="neutral">
                Return to the dashboard
              </Button>
            )}
          </div>
        </Sheet>
      ) : (
        <LoadingLogo />
      )}
    </LoginLayout>
  );
}

export default withAuthenticatedPage(IntegrationCallback);
