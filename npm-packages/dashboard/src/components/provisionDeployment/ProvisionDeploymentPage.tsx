import { useCurrentTeam } from "api/teams";
import { useCurrentProject } from "api/projects";
import {
  findDefaultDeployment,
  useDeployments,
  useProvisionDefaultDeployment,
  useRefreshDeployments,
} from "api/deployments";
import { useProfile } from "api/profile";
import { useRouter } from "next/router";
import { useEffect, useMemo, useRef } from "react";
import { Loading } from "@ui/Loading";
import type { RegionName } from "generatedApi";
import { ProvisionDeploymentForm } from "./ProvisionDeploymentForm";
import { ProvisioningLoading } from "./ProvisioningLoading";

export function ProvisionDeploymentPage({
  deploymentType,
}: {
  deploymentType: "prod" | "dev";
}) {
  const router = useRouter();
  const projectSlug = router.query.project as string;
  const team = useCurrentTeam();
  const project = useCurrentProject();
  const projectId = project?.id ?? null;
  const projectURI = `/t/${team?.slug}/${projectSlug}`;

  const { deployments } = useDeployments(projectId ?? undefined);
  const refreshDeployments = useRefreshDeployments(projectId ?? undefined);
  const member = useProfile();
  const defaultRegion = team?.defaultRegion;
  const provisionDefaultDeployment = useProvisionDefaultDeployment(
    projectId ?? undefined,
    deploymentType,
  );

  const existingDeployment = useMemo(() => {
    if (!deployments) return undefined;
    if (deploymentType === "dev" && member === undefined) return undefined;
    return (
      findDefaultDeployment(deployments, deploymentType, member?.id) ?? null
    );
  }, [deployments, deploymentType, member]);

  useEffect(() => {
    if (existingDeployment) {
      void router.replace(`${projectURI}/${existingDeployment.name}`);
    }
  }, [existingDeployment, projectURI, router]);

  // Auto-provision once when a default region is set.
  const autoProvisionStarted = useRef(false);
  useEffect(() => {
    if (projectId === null) return;
    if (!defaultRegion) return;
    if (existingDeployment !== null) return;

    if (autoProvisionStarted.current) return;
    autoProvisionStarted.current = true;

    void (async () => {
      // `deployments` can be the snapshot from when the dashboard loaded, so
      // fetch the list before concluding the deployment doesn't exist yet. If
      // it does, the effect above redirects to it.
      const freshDeployments = await refreshDeployments();
      if (
        freshDeployments &&
        findDefaultDeployment(freshDeployments, deploymentType, member?.id)
      ) {
        return;
      }
      const name = await provisionDefaultDeployment(
        defaultRegion as RegionName,
      );
      void router.replace(`${projectURI}/${name}`);
    })();
  }, [
    projectId,
    defaultRegion,
    deploymentType,
    projectURI,
    refreshDeployments,
    provisionDefaultDeployment,
    member?.id,
    router,
    existingDeployment,
  ]);

  if (
    projectId === null ||
    deployments === undefined ||
    existingDeployment === undefined
  ) {
    return <Loading />;
  }

  if (defaultRegion) {
    return <ProvisioningLoading deploymentType={deploymentType} />;
  }

  return (
    <ProvisionDeploymentForm
      projectId={projectId}
      projectURI={projectURI}
      deploymentType={deploymentType}
    />
  );
}
