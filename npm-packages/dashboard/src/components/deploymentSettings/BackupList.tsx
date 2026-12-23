import {
  PlatformDeploymentResponse,
  type RoleStatementAction,
} from "@convex-dev/platform/managementApi";
import { ArchiveIcon } from "@radix-ui/react-icons";
import { useContext, useState } from "react";
import {
  useDownloadZipExport,
  useRestoreDeploymentBackup,
} from "hooks/deploymentApi";
import { DeploymentInfoProvider } from "providers/DeploymentInfoProvider";
import { useProjectById } from "api/projects";
import {
  useHasCustomRolePermission,
  useHasProjectAdminPermissions,
} from "api/roles";
import { deploymentResource } from "lib/permissions";
import {
  ConnectedDeployment,
  DeploymentApiProvider,
  DeploymentInfo,
  DeploymentInfoContext,
  MaybeConnectedDeploymentContext,
} from "@common/lib/deploymentContext";
import { permissionDenial } from "@common/lib/useSystemQuery";
import {
  BackupResponse,
  useListCloudBackupsIfAvailable,
  useListDeploymentCloudBackups,
} from "api/backups";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { Loading } from "@ui/Loading";
import { Callout } from "@ui/Callout";
import { EmptySection } from "@common/elements/EmptySection";
import {
  ConvexProvider,
  useConvexConnectionState,
  useQuery,
} from "convex/react";
import udfs from "@common/udfs";
import { BackupListItem, progressMessageForBackup } from "./BackupListItem";
import { BackupDeploymentSelector } from "./BackupDeploymentSelector";
import {
  BackupRestoreRequestor,
  useLatestRestore,
} from "./BackupRestoreStatus";
import { BackupNowButton } from "./BackupNowButton";

type BackupListProps = {
  teamId: number;
  targetDeployment: PlatformDeploymentResponse; // = deployment the settings page is open for
  canCreate: boolean;
  canImport: boolean;
  canDelete: boolean;
  maxCloudBackups: number;
};

export function BackupList({
  teamId,
  targetDeployment,
  canCreate,
  canImport,
  canDelete,
  maxCloudBackups,
}: BackupListProps) {
  const [selectedDeployment, setSelectedDeployment] =
    useState(targetDeployment);

  const { deploymentCloudBackups } = useLaunchDarkly();
  const directDeployment =
    deploymentCloudBackups && targetDeployment.kind === "cloud"
      ? targetDeployment
      : undefined;
  const otherSource =
    directDeployment &&
    selectedDeployment.kind === "cloud" &&
    selectedDeployment.name !== directDeployment.name
      ? selectedDeployment
      : undefined;
  const { backups: deploymentBackups, error } =
    useListDeploymentCloudBackups(directDeployment);
  const selectedBackups = useListCloudBackupsIfAvailable(
    directDeployment ? undefined : selectedDeployment,
  );
  const legacyTargetBackups = useListCloudBackupsIfAvailable(
    directDeployment ? undefined : targetDeployment,
  );
  const backups = directDeployment ? deploymentBackups : selectedBackups;
  const targetBackups = directDeployment
    ? deploymentBackups
    : legacyTargetBackups;

  const latestRestore = useLatestRestore();
  const restoring =
    latestRestore &&
    !["completed", "failed"].includes(latestRestore.state.state)
      ? latestRestore.requestor
      : null;
  const restoreDeploymentBackup = useRestoreDeploymentBackup();
  const listProps = {
    teamId,
    targetBackups,
    targetDeployment,
    restoring,
    canCreate,
    canImport,
    canDelete,
    maxCloudBackups,
    restoreDeploymentBackup,
  };
  const targetInfo = useContext(DeploymentInfoContext);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b text-content-secondary">
        <BackupDeploymentSelector
          selectedDeployment={selectedDeployment}
          onChange={setSelectedDeployment}
          targetDeployment={targetDeployment}
        >
          <BackupNowButton
            teamId={teamId}
            deployment={targetDeployment}
            maxCloudBackups={maxCloudBackups}
            canCreate={canCreate}
            backups={targetBackups}
          />
        </BackupDeploymentSelector>
      </div>
      <div className="scrollbar grow overflow-auto">
        {otherSource ? (
          <DeploymentInfoProvider
            key={otherSource.name}
            deploymentOverride={otherSource.name}
            deploymentUrlOverride={otherSource.deploymentUrl}
          >
            <SourceBackupConnection
              source={otherSource}
              targetInfo={targetInfo}
              listProps={listProps}
            />
          </DeploymentInfoProvider>
        ) : directDeployment && selectedDeployment.kind !== "cloud" ? (
          <Callout>Choose a cloud deployment to view its backups.</Callout>
        ) : directDeployment && error ? (
          <BackupListError error={error} />
        ) : !backups ? (
          <Loading />
        ) : (
          <BackupListForDeployment
            {...listProps}
            backups={backups}
            isDirectList={directDeployment !== undefined}
          />
        )}
      </div>
    </div>
  );
}

type CloudDeployment = Extract<PlatformDeploymentResponse, { kind: "cloud" }>;

type BackupRowsProps = BackupListProps & {
  targetBackups: BackupResponse[] | null | undefined;
  restoring: BackupRestoreRequestor | null;
  restoreDeploymentBackup: ReturnType<typeof useRestoreDeploymentBackup>;
};

function SourceBackupConnection({
  source,
  targetInfo,
  listProps,
}: {
  source: CloudDeployment;
  targetInfo: DeploymentInfo;
  listProps: BackupRowsProps;
}) {
  const info = useContext(DeploymentInfoContext);
  // The nested provider inherits the destination context while resolving the source.
  if (info === targetInfo) return <Loading />;
  return (
    <DeploymentApiProvider deploymentOverride={source.name}>
      <SourceBackupList source={source} listProps={listProps} />
    </DeploymentApiProvider>
  );
}

function SourceBackupList({
  source,
  listProps,
}: {
  source: CloudDeployment;
  listProps: BackupRowsProps;
}) {
  const connected = useContext(MaybeConnectedDeploymentContext);
  if (connected?.loading) return <Loading />;
  if (!connected?.deployment) return <BackupListError />;
  return (
    <ConvexProvider client={connected.deployment.client}>
      <SourceBackupRows
        source={source}
        sourceConnection={connected.deployment}
        listProps={listProps}
      />
    </ConvexProvider>
  );
}

function SourceBackupRows({
  source,
  sourceConnection,
  listProps,
}: {
  source: CloudDeployment;
  sourceConnection: ConnectedDeployment;
  listProps: BackupRowsProps;
}) {
  const { backups, error } = useListDeploymentCloudBackups(source);
  const { isWebSocketConnected, connectionRetries } =
    useConvexConnectionState();
  const { project } = useProjectById(source.projectId);
  const resource =
    project &&
    deploymentResource(project, { ...source, creator: source.creator ?? null });
  const isAdmin = useHasProjectAdminPermissions(source.projectId);
  const nonAdminCanWrite = source.deploymentType !== "prod";
  const canDelete = useHasCustomRolePermission(
    project?.teamId,
    "deployment:backups:delete",
    resource,
    nonAdminCanWrite,
  );
  const canImport = useHasCustomRolePermission(
    project?.teamId,
    "deployment:backups:import",
    resource,
    nonAdminCanWrite,
  );
  const canDownload = useHasCustomRolePermission(
    project?.teamId,
    "deployment:backups:download",
    resource,
    true,
  );

  if (error || (!isWebSocketConnected && connectionRetries >= 2)) {
    return <BackupListError error={error} />;
  }
  if (!backups) return <Loading />;
  return (
    <BackupListForDeployment
      {...listProps}
      backups={backups}
      isDirectList
      sourceConnection={sourceConnection}
      canDelete={isAdmin || canDelete === true}
      missingSourcePermission={
        isAdmin
          ? undefined
          : canImport !== true
            ? "deployment:backups:import"
            : canDownload !== true
              ? "deployment:backups:download"
              : undefined
      }
    />
  );
}

function BackupListError({ error }: { error?: Error }) {
  return (
    <Callout variant="error">
      {error && permissionDenial(error)
        ? "You do not have permission to view backups on this deployment."
        : "Could not load backups from this deployment."}
    </Callout>
  );
}

function BackupListForDeployment({
  teamId,
  backups,
  targetBackups,
  isDirectList,
  targetDeployment,
  restoring,
  canCreate,
  canImport,
  missingSourcePermission,
  canDelete,
  maxCloudBackups,
  sourceConnection,
  restoreDeploymentBackup,
}: BackupRowsProps & {
  backups: BackupResponse[];
  isDirectList: boolean;
  missingSourcePermission?: RoleStatementAction;
  sourceConnection?: ConnectedDeployment;
}) {
  const existingCloudBackup = useQuery(
    udfs.latestExport.latestCloudExport,
    isDirectList ? "skip" : {},
  );

  const latestBackupInTargetDeployment =
    (targetDeployment.kind === "cloud" && targetBackups?.[0]) || null;

  const someBackupInProgress =
    targetDeployment.kind === "cloud" &&
    (targetBackups ?? []).some(
      (backup) => backup.state === "requested" || backup.state === "inProgress",
    );

  const downloadZipExport = useDownloadZipExport({
    format: "zip",
    include_storage: true,
  });

  return backups.length === 0 ? (
    <EmptySection
      Icon={ArchiveIcon}
      header="No backups in this deployment."
      body="Set a backup schedule or take a manual backup so you can restore your deployment data later."
      learnMoreButton={{
        href: "https://docs.convex.dev/database/backup-restore",
        children: "Learn more about backups.",
      }}
      sheet={false}
    />
  ) : (
    <div className="flex flex-col divide-y px-4 py-2">
      {backups.map((backup) => (
        <BackupListItem
          key={backup.id === null ? backup.snapshotId : backup.id}
          teamId={teamId}
          backup={backup}
          restoring={
            backup.id === null
              ? restoring?.type === "restore" &&
                restoring.sourceDeploymentName ===
                  backup.sourceDeploymentName &&
                restoring.sourceExportId === backup.snapshotId
              : restoring?.type === "cloudRestore" &&
                BigInt(backup.id) === restoring.sourceCloudBackupId
          }
          someBackupInProgress={someBackupInProgress}
          someRestoreInProgress={restoring !== null}
          latestBackupInTargetDeployment={latestBackupInTargetDeployment}
          targetBackups={targetBackups}
          targetDeployment={targetDeployment}
          downloadZipExport={downloadZipExport}
          canCreate={canCreate}
          canImport={canImport}
          missingSourcePermission={missingSourcePermission}
          canDelete={canDelete}
          sourceConnection={sourceConnection}
          restoreDeploymentBackup={restoreDeploymentBackup}
          maxCloudBackups={maxCloudBackups}
          progressMessage={
            backup.id === null
              ? (backup.progressMessage ?? null)
              : progressMessageForBackup(backup, existingCloudBackup)
          }
        />
      ))}
    </div>
  );
}
