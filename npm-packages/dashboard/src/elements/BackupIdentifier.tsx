import type { CloudImportProps } from "@common/lib/deploymentContext";
import { BackupResponse, useGetCloudBackup } from "api/backups";
import { useDeploymentByName } from "api/deployments";
import { useCurrentTeam } from "api/teams";
import { useProjectById } from "api/projects";
import { Loading } from "@ui/Loading";

type BackupIdentity = Pick<
  BackupResponse,
  "sourceDeploymentName" | "requestedTime"
>;

export function BackupIdentifier({ backup }: { backup: BackupIdentity }) {
  const team = useCurrentTeam();
  const { deployment } = useDeploymentByName(backup.sourceDeploymentName);
  const { project } = useProjectById(deployment?.projectId);
  const prefix = team && project ? `${team.slug}-${project.slug}-` : "";
  return (
    <span className="text-xs text-content-secondary">
      {prefix}
      {backup.sourceDeploymentName}-{new Date(backup.requestedTime).getTime()}
    </span>
  );
}

export function CloudImport({
  prefix = "restored from backup: ",
  ...source
}: CloudImportProps) {
  const legacyBackup = useGetCloudBackup(
    "sourceCloudBackupId" in source ? source.sourceCloudBackupId : undefined,
  );
  const backup =
    "sourceDeploymentName" in source
      ? {
          sourceDeploymentName: source.sourceDeploymentName,
          requestedTime: source.sourceRequestedTime,
        }
      : legacyBackup;
  const ident = backup ? (
    <BackupIdentifier backup={backup} />
  ) : (
    <Loading fullHeight={false} className="inline-block h-3 w-80" />
  );
  return (
    <span>
      {prefix}
      {ident}
    </span>
  );
}
