import { GoogleAnalytics } from "elements/GoogleAnalytics";

import { useProjectDeployment } from "api/deployments";
import { useTeamEntitlements } from "api/teams";
import { useCurrentProject } from "api/projects";
import { useAccessToken } from "hooks/useServerSideData";
import { useReportCanonicalCloudUrl } from "hooks/useCanonicalCloudUrl";
import { useRouter } from "next/router";
import { JSX, useEffect } from "react";
import { usePostHog } from "hooks/usePostHog";
import { useGlobalLDContext } from "hooks/useLaunchDarkly";
import { useLDContextWithDeployment } from "hooks/useLaunchDarklyContext";
import { WaitForDeploymentApi } from "@common/lib/deploymentContext";
import {
  DeploymentDashboardLayout as CommonDeploymentDashboardLayout,
  DeploymentDashboardShell,
} from "@common/layouts/DeploymentDashboardLayout";

type LayoutProps = {
  children: JSX.Element;
};

// Goes above the deployment providers, so it stays mounted while they connect
// and when switching deployments.
export function CurrentDeploymentDashboardShell({ children }: LayoutProps) {
  const { query } = useRouter();
  const project = useCurrentProject();
  const entitlements = useTeamEntitlements(project?.teamId);
  const auditLogsEnabled =
    entitlements && entitlements.auditLogRetentionDays !== 0;

  return (
    <DeploymentDashboardShell
      uriPrefix={`/t/${query.team}/${query.project}/${query.deploymentName}`}
      auditLogsEnabled={auditLogsEnabled}
    >
      {children}
    </DeploymentDashboardShell>
  );
}

export function CurrentDeploymentDashboardLayout({ children }: LayoutProps) {
  const [accessToken] = useAccessToken();

  return accessToken ? (
    <CurrentDeploymentDashboardLayoutWhenLoggedIn>
      {children}
    </CurrentDeploymentDashboardLayoutWhenLoggedIn>
  ) : (
    // Render the page without the layout so the page can get it's server side props.
    children
  );
}

function CurrentDeploymentDashboardLayoutWhenLoggedIn({
  children,
}: LayoutProps & {}) {
  const router = useRouter();
  const { query } = router;
  const projectsURI = `/t/${query.team}/${query.project}`;

  const project = useCurrentProject();
  const { isMissing } = useProjectDeployment(
    project?.id,
    typeof query.deploymentName === "string" ? query.deploymentName : undefined,
  );

  const { capture } = usePostHog();

  useEffect(() => {
    if (isMissing) {
      // The deployment may have been deleted while the dashboard was open.
      void router.push(projectsURI);
    }
  });

  return (
    <WaitForDeploymentApi>
      <GoogleAnalytics />
      <ReportCanonicalCloudUrl />
      <LaunchDarklyWithDeployment>
        <CommonDeploymentDashboardLayout
          onRanCustomQuery={() => capture("ran_custom_query")}
          onCopiedQueryResult={() => capture("copied_query_result")}
        >
          {children}
        </CommonDeploymentDashboardLayout>
      </LaunchDarklyWithDeployment>
    </WaitForDeploymentApi>
  );
}

function ReportCanonicalCloudUrl() {
  const { query } = useRouter();
  useReportCanonicalCloudUrl(query.deploymentName?.toString());
  return null;
}

function LaunchDarklyWithDeployment({
  children,
}: {
  children: React.ReactElement;
}) {
  const [, setContext] = useGlobalLDContext();
  const localContext = useLDContextWithDeployment();
  useEffect(() => {
    if (localContext) {
      setContext(localContext);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(localContext), setContext]);

  return children;
}
