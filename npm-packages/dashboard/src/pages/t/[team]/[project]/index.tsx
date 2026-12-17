import type { GetServerSideProps } from "next";
import { useDeployments } from "api/deployments";
import { useCurrentTeam } from "api/teams";
import { useCurrentProject } from "api/projects";
import { useProfile } from "api/profile";
import { useRouter } from "next/router";
import { Loading } from "@ui/Loading";
import { useEffect } from "react";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { PROVISION_DEV_PAGE_NAME } from "@common/lib/deploymentContext";
import type {
  PlatformDeploymentResponse,
  ProjectResponse,
} from "@convex-dev/platform/managementApi";
import type { MemberResponse } from "generatedApi";
import { getAccessToken } from "server/workos";
import {
  getServerSideProps as getDashboardProps,
  retryingFetch,
} from "lib/ssr";

function defaultDeploymentPath(
  teamSlug: string,
  projectSlug: string,
  deployments: PlatformDeploymentResponse[],
  memberId: number | undefined,
) {
  const defaultProdDeployment = deployments.find(
    (d) => d.kind === "cloud" && d.deploymentType === "prod" && d.isDefault,
  );
  const myDefaultDevDeployment = deployments.find(
    (d) =>
      d.kind === "cloud" &&
      d.deploymentType === "dev" &&
      d.creator === memberId &&
      d.isDefault,
  );
  const shownDeployment =
    myDefaultDevDeployment ?? defaultProdDeployment ?? deployments[0];
  return `/t/${teamSlug}/${projectSlug}/${shownDeployment?.name ?? PROVISION_DEV_PAGE_NAME}`;
}

export const getServerSideProps: GetServerSideProps = async (context) => {
  const { team, project } = context.query;
  const token = await getAccessToken(context.req).catch(() => null);
  if (token && typeof team === "string" && typeof project === "string") {
    const destination = await fetchDefaultDeploymentPath(
      team,
      project,
      token.accessToken,
    ).catch((e) => {
      console.error("Couldn't resolve the project's default deployment", e);
      return undefined;
    });
    if (destination) {
      return { redirect: { destination, permanent: false } };
    }
  }
  return getDashboardProps(context);
};

async function fetchDefaultDeploymentPath(
  teamSlug: string,
  projectSlug: string,
  accessToken: string,
): Promise<string | undefined> {
  const bigBrainUrl = process.env.NEXT_PUBLIC_BIG_BRAIN_URL;
  const fetchJson = async <T,>(url: string): Promise<T | undefined> => {
    const resp = await retryingFetch(url, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return resp.ok ? ((await resp.json()) as T) : undefined;
  };
  const [projectDetails, profile] = await Promise.all([
    fetchJson<ProjectResponse>(
      `${bigBrainUrl}/v1/teams/${encodeURIComponent(teamSlug)}/projects/${encodeURIComponent(projectSlug)}`,
    ),
    fetchJson<MemberResponse>(`${bigBrainUrl}/api/dashboard/profile`),
  ]);
  if (!projectDetails || !profile) {
    return undefined;
  }
  const deployments = await fetchJson<PlatformDeploymentResponse[]>(
    `${bigBrainUrl}/v1/projects/${projectDetails.id}/list_deployments?includeLocal=true`,
  );
  if (!deployments) {
    return undefined;
  }
  return defaultDeploymentPath(
    projectDetails.teamSlug,
    projectDetails.slug,
    deployments,
    profile.id,
  );
}

export default withAuthenticatedPage(function RedirectToDeployment() {
  const router = useRouter();
  const currentTeam = useCurrentTeam();
  const currentProject = useCurrentProject();
  const { deployments } = useDeployments(currentProject?.id);
  const member = useProfile();

  useEffect(() => {
    if (!currentTeam || !currentProject || !deployments) {
      return;
    }
    void router.replace(
      defaultDeploymentPath(
        currentTeam.slug,
        currentProject.slug,
        deployments,
        member?.id,
      ),
    );
  }, [deployments, currentTeam, currentProject, member?.id, router]);

  return <Loading />;
});
