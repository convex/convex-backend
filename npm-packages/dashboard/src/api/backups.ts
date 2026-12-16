import {
  components,
  CloudBackupResponse,
  ConfigurePeriodicBackupArgs,
  PeriodicBackupConfig,
  RequestCloudBackupArgs,
} from "generatedApi";
import { PlatformDeploymentResponse } from "@convex-dev/platform/managementApi";
import { Id } from "system-udfs/convex/_generated/dataModel";
import { usePaginatedQuery_experimental } from "convex/react";
import { useContext, useEffect } from "react";
import { useInterval, useUpdate } from "react-use";
import { PermissionsContext } from "@common/lib/deploymentContext";
import udfs from "@common/udfs";
import {
  useGetDeploymentBackupSchedule,
  useRequestDeploymentBackup,
  useUpdateDeploymentBackupSchedule,
} from "hooks/deploymentApi";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { useBBQuery, useBBMutation } from "./api";

// Annotate the backup response with a bit more information.
// TODO: Figure out how to type the enum better on big brain's end.
type BigBrainBackupResponse = Omit<
  CloudBackupResponse,
  "snapshotId" | "state"
> &
  (
    | {
        state: "complete" | "inProgress";
        // document id of the snapshot stored in the backend
        snapshotId: Id<"_exports">;
      }
    | { state: "requested" | "failed" | "canceled" }
  );

type DeploymentBackupResponse = Omit<
  BigBrainBackupResponse,
  "id" | "expirationTime" | "snapshotId"
> & {
  id: null;
  snapshotId: Id<"_exports">;
  expirationTime: number | null;
  progressMessage?: string | null;
};

export type BackupResponse = BigBrainBackupResponse | DeploymentBackupResponse;

const backupPageSize = 50;

export function useLastCloudBackupTime(
  deployment: PlatformDeploymentResponse | undefined,
): number | null | undefined {
  const { useIsOperationAllowed } = useContext(PermissionsContext);
  const canViewBackups = useIsOperationAllowed("ViewBackups");
  const enabled = deployment?.kind === "cloud" && canViewBackups;
  const { data, canLoadMore, loadMore, status } =
    usePaginatedQuery_experimental({
      query: udfs.latestExport.listCloudBackups,
      args: enabled ? {} : "skip",
      initialNumItems: backupPageSize,
    });
  const now = Date.now();
  const backup = data?.find(
    (candidate) =>
      candidate.state === "completed" &&
      (timestampMillis(candidate.expiration_ts) ?? Infinity) > now,
  );
  const needsMore = canLoadMore && backup === undefined;
  useEffect(() => {
    if (needsMore) loadMore(backupPageSize);
  }, [needsMore, loadMore]);

  const update = useUpdate();
  // Expiration can pass while the subscription is idle.
  useInterval(update, backup?.expiration_ts === undefined ? null : 5000);

  if (deployment && deployment.kind !== "cloud") return null;
  if (!enabled || status === "pending" || needsMore) return undefined;
  return status === "success" ? (backup?._creationTime ?? null) : null;
}

export function useListDeploymentCloudBackups(
  deployment:
    | Extract<PlatformDeploymentResponse, { kind: "cloud" }>
    | undefined,
) {
  const { data, canLoadMore, loadMore, error, status } =
    usePaginatedQuery_experimental({
      query: udfs.latestExport.listCloudBackups,
      args: deployment ? {} : "skip",
      initialNumItems: backupPageSize,
    });
  useEffect(() => {
    if (canLoadMore) loadMore(backupPageSize);
  }, [canLoadMore, loadMore]);

  const now = Date.now();
  const backups =
    deployment && status === "success" && !canLoadMore
      ? data
          .map(
            (backup): DeploymentBackupResponse => ({
              id: null,
              snapshotId: backup._id,
              sourceDeploymentId: deployment.id,
              sourceDeploymentName: deployment.name,
              requestedTime: backup._creationTime,
              includeStorage: backup.format.include_storage,
              expirationTime: timestampMillis(backup.expiration_ts),
              completedTime: timestampMillis(backup.complete_ts),
              progressMessage: backup.progress_message,
              state:
                backup.state === "completed"
                  ? "complete"
                  : backup.state === "in_progress"
                    ? "inProgress"
                    : backup.state,
            }),
          )
          .filter(
            (backup) =>
              backup.state === "requested" ||
              backup.state === "inProgress" ||
              backup.expirationTime === null ||
              backup.expirationTime > now,
          )
      : undefined;
  const update = useUpdate();
  // A subscription can stay idle as a backup's expiration passes.
  useInterval(
    update,
    backups?.some((backup) => backup.state === "complete") ? 5000 : null,
  );
  return { backups, error };
}

function timestampMillis(timestamp: bigint | undefined) {
  return timestamp === undefined ? null : Number(timestamp / BigInt(1000000));
}

export function useListCloudBackups(
  deploymentId: number | undefined | null,
): BackupResponse[] | undefined | null {
  const { data } = useBBQuery({
    path: `/deployments/{deployment_id}/list_cloud_backups`,
    pathParams: {
      deployment_id: (deploymentId ?? undefined)?.toString() || "",
    },
    swrOptions: { refreshInterval: 5000 },
  });
  if (deploymentId === null) return null;
  return data as BackupResponse[] | undefined;
}

// Returns null if backups are unavailable (non-cloud deployments),
// undefined while loading, or the backup list when loaded.
export function useListCloudBackupsIfAvailable(
  deployment: PlatformDeploymentResponse | undefined,
): BackupResponse[] | null | undefined {
  const deploymentId = !deployment
    ? undefined
    : deployment.kind === "cloud"
      ? deployment.id
      : null;
  return useListCloudBackups(deploymentId);
}

export function useGetCloudBackup(cloudBackupId?: number) {
  const { data } = useBBQuery({
    path: `/cloud_backups/{cloud_backup_id}`,
    pathParams: {
      cloud_backup_id: cloudBackupId?.toString() || "",
    },
    swrOptions: {
      refreshInterval: 5000,
    },
  });
  return data as BackupResponse | undefined;
}

export function useRequestCloudBackup(
  deploymentId?: components["schemas"]["DeploymentId"],
) {
  const { deploymentCloudBackups } = useLaunchDarkly();
  const requestDeploymentBackup = useRequestDeploymentBackup();
  const requestBigBrainBackup = useBBMutation({
    path: `/deployments/{deployment_id}/request_cloud_backup`,
    pathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    mutateKey: `/deployments/{deployment_id}/list_cloud_backups`,
    mutatePathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    successToast: "Started a new backup.",
  });
  return (args: RequestCloudBackupArgs) =>
    deploymentCloudBackups && deploymentId !== undefined
      ? requestDeploymentBackup(args)
      : requestBigBrainBackup(args);
}

export function useDeleteCloudBackup(
  deploymentId: number,
  cloudBackupId?: number,
) {
  return useBBMutation({
    path: `/cloud_backups/{cloud_backup_id}/delete`,
    pathParams: {
      cloud_backup_id: cloudBackupId?.toString() || "",
    },
    mutateKey: `/deployments/{deployment_id}/list_cloud_backups`,
    mutatePathParams: {
      deployment_id: deploymentId.toString(),
    },
    successToast: "Backup deleted.",
  });
}

export function useCancelCloudBackup(
  deploymentId: number,
  cloudBackupId?: number,
) {
  return useBBMutation({
    path: `/cloud_backups/{cloud_backup_id}/cancel`,
    pathParams: {
      cloud_backup_id: cloudBackupId?.toString() || "",
    },
    mutateKey: `/deployments/{deployment_id}/list_cloud_backups`,
    mutatePathParams: {
      deployment_id: deploymentId.toString(),
    },
    successToast: "Backup canceled.",
  });
}

export function useConfigurePeriodicBackup(deploymentId?: number) {
  const { deploymentBackupSchedule } = useLaunchDarkly();
  const updateDeploymentSchedule = useUpdateDeploymentBackupSchedule();
  const configureBigBrainSchedule = useBBMutation({
    path: `/deployments/{deployment_id}/configure_periodic_backup`,
    pathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    mutateKey: `/deployments/{deployment_id}/get_periodic_backup_config`,
    mutatePathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
  });
  return (args: ConfigurePeriodicBackupArgs) =>
    deploymentBackupSchedule && deploymentId !== undefined
      ? updateDeploymentSchedule(args)
      : configureBigBrainSchedule(args);
}

export function useDisablePeriodicBackup(deploymentId?: number) {
  const { deploymentBackupSchedule } = useLaunchDarkly();
  const updateDeploymentSchedule = useUpdateDeploymentBackupSchedule();
  const disableBigBrainSchedule = useBBMutation({
    path: `/deployments/{deployment_id}/disable_periodic_backup`,
    pathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    mutateKey: `/deployments/{deployment_id}/get_periodic_backup_config`,
    mutatePathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    successToast: "Scheduled backups are now disabled.",
  });
  return () =>
    deploymentBackupSchedule && deploymentId !== undefined
      ? updateDeploymentSchedule()
      : disableBigBrainSchedule();
}

export function useGetPeriodicBackupConfig(
  deploymentId?: number,
): PeriodicBackupConfig | null | undefined {
  const { deploymentBackupSchedule } = useLaunchDarkly();
  const readFromDeployment =
    deploymentBackupSchedule && deploymentId !== undefined;
  const { data: schedule } = useGetDeploymentBackupSchedule(readFromDeployment);
  const { data } = useBBQuery({
    path: `/deployments/{deployment_id}/get_periodic_backup_config`,
    pathParams: {
      deployment_id: readFromDeployment ? "" : deploymentId?.toString() || "",
    },
    swrOptions: { refreshInterval: 5000 },
  });
  return readFromDeployment
    ? schedule && { ...schedule, sourceDeploymentId: deploymentId }
    : data;
}

export function useRestoreFromCloudBackup(deploymentId?: number) {
  return useBBMutation({
    path: `/deployments/{deployment_id}/restore_from_cloud_backup`,
    pathParams: {
      deployment_id: deploymentId?.toString() || "",
    },
    successToast: "Cloud backup restoration successfully requested.",
  });
}
