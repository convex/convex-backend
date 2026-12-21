import { Link } from "@ui/Link";
import { useCurrentTeam } from "api/teams";
import { useCurrentDeployment, useDeploymentByName } from "api/deployments";
import { useProjectById } from "api/projects";
import { usePreviewDeployKeys } from "api/accessTokens";

export function deployKeyFragment(tokenId: number) {
  return `deploy-key-${tokenId}`;
}

export function DeployKeyLink({
  tokenId,
  deploymentName,
  projectId,
}: {
  tokenId?: number | null;
  deploymentName?: string;
  projectId?: number;
}) {
  const team = useCurrentTeam();
  const { deployment } = useDeploymentByName(
    tokenId ? deploymentName : undefined,
  );
  const resolvedProjectId = projectId ?? deployment?.projectId;
  const { project } = useProjectById(tokenId ? resolvedProjectId : undefined);
  const previewDeployKeys = usePreviewDeployKeys(
    tokenId && (!deployment || deployment.deploymentType === "preview")
      ? resolvedProjectId
      : undefined,
  );
  const isPreviewDeployKey = !!previewDeployKeys?.some(
    (key) => key.id === tokenId,
  );

  const settingsPath =
    team && project
      ? isPreviewDeployKey
        ? `/t/${team.slug}/${project.slug}/settings`
        : deployment?.kind === "cloud"
          ? `/t/${team.slug}/${project.slug}/${deployment.name}/settings`
          : undefined
      : undefined;
  const text = isPreviewDeployKey ? "A preview deploy key" : "A deploy key";

  if (!tokenId || !settingsPath) {
    return <span className="font-semibold">{text}</span>;
  }

  return (
    <Link
      target="_blank"
      className="rounded-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-border-selected"
      href={`${settingsPath}#${deployKeyFragment(tokenId)}`}
    >
      {text}
    </Link>
  );
}

export function CurrentDeploymentDeployKeyLink({
  tokenId,
}: {
  tokenId: number;
}) {
  const deployment = useCurrentDeployment();
  return <DeployKeyLink tokenId={tokenId} deploymentName={deployment?.name} />;
}
