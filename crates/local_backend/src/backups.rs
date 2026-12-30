use std::time::Duration;

use anyhow::Context;
use application::{
    snapshot_import::start_stored_import,
    Application,
    ExportRequest,
};
use axum::{
    extract::FromRef,
    response::{
        IntoResponse,
        Response,
    },
};
use chrono::{
    TimeZone,
    Utc,
};
use common::{
    components::ComponentPath,
    document::ParsedDocument,
    execution_context::RequestMetadata,
    http::{
        extract::{
            Json,
            MtState,
            Path,
            Query,
        },
        ExtractRequestMetadata,
        HttpResponseError,
        PaginationMetadata,
    },
    knobs::CLOUD_BACKUP_DEFAULT_EXPIRATION,
    runtime::Runtime,
    types::{
        is_daily_or_weekly_backup_schedule,
        Backup,
        BackupBase,
        BackupError,
        BackupScheduleBody,
        BackupScheduleRequest,
        BackupScheduleResponse,
        CanceledBackup,
        CompleteBackup,
        FailedBackup,
        InProgressBackup,
        PublishedBackupSchedule,
        RequestedBackup,
        SetBackupScheduleRequest,
        SetPublishedBackupScheduleRequest,
    },
};
use database::{
    unauthorized_error,
    Transaction,
};
use errors::ErrorMetadata;
use http::{
    header,
    StatusCode,
};
use keybroker::{
    DeploymentOp,
    Identity,
};
use model::{
    backend_info::BackendInfoModel,
    backup_schedule::{
        BackupSchedule,
        BackupScheduleModel,
    },
    deployment_audit_log::types::DeploymentAuditLogEvent,
    exports::{
        types::{
            Export,
            ExportFormat,
            ExportRequestor,
        },
        ExportsModel,
    },
    snapshot_imports::types::{
        ImportFormat,
        ImportMode,
        ImportRequestor,
        RestoreSource,
    },
};
use roles::RequireDeploymentOp;
use runtime::prod::ProdRuntime;
use serde::{
    Deserialize,
    Serialize,
};
use utoipa::{
    IntoParams,
    ToSchema,
};
use utoipa_axum::router::OpenApiRouter;
use value::DeveloperDocumentId;

use crate::{
    authentication::ExtractIdentity,
    snapshot_export::{
        cancel_export_with_audit,
        delete_export_with_audit,
        zip_export_response,
    },
    LocalAppState,
};

#[derive(Deserialize, IntoParams)]
pub struct ListBackupsArgs {
    /// Maximum number of backups to return.
    #[param(default = 50, minimum = 1, maximum = 100)]
    limit: Option<usize>,
    /// Cursor from a previous response to fetch the next page.
    cursor: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct ListBackupsResponse {
    backups: Vec<Backup>,
    pagination: PaginationMetadata,
}

/// List backups
///
/// Backups are returned newest first. Completed backups are visible until
/// they expire. Failed and canceled backups are visible for 30 days.
/// Requires `deployment:backups:view`.
#[utoipa::path(
    get,
    path = "/backups",
    tag = "Backups",
    params(ListBackupsArgs),
    responses(
        (status = 200, body = ListBackupsResponse),
        (status = 400, description = "Invalid limit or cursor"),
        (status = 403, description = "Permission denied"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn list_backups(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Query(ListBackupsArgs { limit, cursor }): Query<ListBackupsArgs>,
) -> Result<Json<ListBackupsResponse>, HttpResponseError> {
    identity.require_operation(DeploymentOp::ViewBackups)?;
    let limit = limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "LimitOutOfRange",
            "The limit for backups must be between 1 and 100",
        ))
        .into());
    }
    let app = &st.application;
    let cursor = cursor
        .map(|cursor| app.key_broker().decrypt_cursor(cursor))
        .transpose()?;
    let mut tx = app.begin(identity).await?;
    let (backups, next_cursor) = ExportsModel::new(&mut tx)
        .list_cloud_backups(cursor, limit)
        .await?;
    Ok(Json(ListBackupsResponse {
        backups: backups
            .into_iter()
            .map(|backup| backup_response(backup, &st.instance_name))
            .collect(),
        pagination: PaginationMetadata {
            has_more: next_cursor.is_some(),
            next_cursor: next_cursor.map(|cursor| app.key_broker().encrypt_cursor(&cursor)),
        },
    }))
}

/// Get backup
///
/// Requires `deployment:backups:view`.
#[utoipa::path(
    get,
    path = "/backups/{id}",
    tag = "Backups",
    params(("id" = String, Path, description = "Backup ID")),
    responses(
        (status = 200, body = Backup),
        (status = 400, description = "Invalid backup ID"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Backup not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn get_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Path(id): Path<String>,
) -> Result<Json<Backup>, HttpResponseError> {
    identity.require_operation(DeploymentOp::ViewBackups)?;
    let id = parse_id(&id)?;
    let mut tx = st.application.begin(identity).await?;
    let backup = ExportsModel::new(&mut tx)
        .get_cloud_backup(id)
        .await?
        .context(ErrorMetadata::not_found(
            "BackupNotFound",
            "Backup not found",
        ))?;
    Ok(Json(backup_response(backup, &st.instance_name)))
}

fn parse_id(id: &str) -> anyhow::Result<DeveloperDocumentId> {
    id.parse().context(ErrorMetadata::bad_request(
        "InvalidBackupId",
        "Invalid backup ID",
    ))
}

fn backup_response(backup: ParsedDocument<Export>, source_deployment_name: &str) -> Backup {
    let ExportFormat::Zip { include_storage } = backup.format();
    let base = BackupBase {
        id: backup.developer_id().to_string(),
        source_deployment_name: source_deployment_name.to_owned(),
        include_storage,
        requested_time: f64::from(backup.creation_time()) as i64,
    };
    let millis = |nanos| Duration::from_nanos(nanos).as_millis() as i64;
    match backup.into_value() {
        Export::Requested { expiration_ts, .. } => Backup::Requested(RequestedBackup {
            base,
            expiration_time: millis(expiration_ts),
        }),
        Export::InProgress {
            start_ts,
            expiration_ts,
            progress_message,
            ..
        } => Backup::InProgress(InProgressBackup {
            base,
            start_time: millis(start_ts.into()),
            expiration_time: millis(expiration_ts),
            progress_message,
        }),
        Export::Completed {
            start_ts,
            complete_ts,
            expiration_ts,
            size,
            ..
        } => Backup::Complete(CompleteBackup {
            base,
            start_time: millis(start_ts.into()),
            completed_time: millis(complete_ts.into()),
            expiration_time: millis(expiration_ts),
            size_bytes: size,
        }),
        Export::Failed {
            start_ts,
            failed_ts,
            error_message,
            ..
        } => Backup::Failed(FailedBackup {
            base,
            start_time: millis(start_ts.into()),
            failed_time: millis(failed_ts.into()),
            error: error_message.map(|message| BackupError { message }),
        }),
        Export::Canceled {
            start_ts,
            canceled_ts,
            ..
        } => Backup::Canceled(CanceledBackup {
            base,
            start_time: start_ts.map(|ts| millis(ts.into())),
            canceled_time: millis(canceled_ts.into()),
        }),
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RequestCloudBackup {
    /// Whether to include file storage. Defaults to `true` when omitted.
    #[serde(default = "default_include_storage")]
    #[schema(default = true)]
    include_storage: bool,
}

fn default_include_storage() -> bool {
    true
}

/// Request backup
///
/// Save `id` from the `requested` response and poll
/// [Get backup](/deployment-api/get-backup) or
/// [List backups](/deployment-api/list-backups).
///
/// - `requested` → `inProgress` when Convex starts creating the backup.
/// - `requested` or `inProgress` → `failed` if included file storage exceeds
///   the export limit, or → `canceled` via [Cancel
///   backup](/deployment-api/cancel-backup).
/// - `inProgress` → `complete` when the ZIP is ready.
///   [Download](/deployment-api/download-backup) or
///   [restore](/deployment-api/restore-backup) before `expirationTime`, or
///   [delete](/deployment-api/delete-backup) to expire it early.
///
/// Get and List hide completed backups at `expirationTime` and failed or
/// canceled backups 30 days after they end.
/// [Scheduled backups](/deployment-api/set-backup-schedule) follow the same
/// flow.
///
/// Requires `deployment:backups:create`.
#[utoipa::path(
    post,
    path = "/backups/request",
    operation_id = "request_backup",
    tag = "Backups",
    request_body = inline(Option<RequestCloudBackup>),
    responses(
        (status = 200, body = Backup),
        (status = 400, description = "BadJsonBody, ExportInProgress, MaxCloudBackupsReached, or ExportFileStorageTooLarge"),
        (status = 403, description = "Permission denied or backup entitlement unavailable"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
#[fastrace::trace]
pub async fn request_cloud_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    payload: Option<Json<Option<RequestCloudBackup>>>,
) -> Result<Json<Backup>, HttpResponseError> {
    let include_storage = payload
        .and_then(|Json(request)| request)
        .map(|request| request.include_storage)
        .unwrap_or_else(default_include_storage);
    let backup = st
        .application
        .request_export_document(
            identity,
            request_metadata,
            ExportFormat::Zip { include_storage },
            ExportRequest::CloudBackup,
        )
        .await?;
    Ok(Json(backup_response(backup, &st.instance_name)))
}

/// Cancel backup
///
/// Requires `deployment:backups:delete`.
#[utoipa::path(
    post,
    path = "/backups/{id}/cancel",
    tag = "Backups",
    params(("id" = String, Path, description = "Backup ID")),
    responses(
        (status = 200, description = "Backup canceled"),
        (status = 400, description = "Invalid backup ID"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Backup not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn cancel_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Path(id): Path<String>,
) -> Result<StatusCode, HttpResponseError> {
    let (tx, id) = begin_backup_mutation(&st, identity, &id).await?;
    cancel_export_with_audit(&st, tx, request_metadata, id).await
}

/// Delete backup
///
/// Only completed backups can be deleted.
/// Requires `deployment:backups:delete`.
#[utoipa::path(
    delete,
    path = "/backups/{id}",
    tag = "Backups",
    params(("id" = String, Path, description = "Backup ID")),
    responses(
        (status = 200, description = "Backup deleted"),
        (status = 400, description = "Invalid backup ID or backup is not complete"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Backup not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn delete_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Path(id): Path<String>,
) -> Result<StatusCode, HttpResponseError> {
    let (tx, id) = begin_backup_mutation(&st, identity, &id).await?;
    delete_export_with_audit(&st, tx, request_metadata, id).await
}

async fn begin_backup_mutation(
    st: &LocalAppState,
    identity: Identity,
    id: &str,
) -> anyhow::Result<(Transaction<ProdRuntime>, DeveloperDocumentId)> {
    identity.require_operation(DeploymentOp::DeleteBackups)?;
    let id = parse_id(id)?;
    let mut tx = st.application.begin(identity).await?;
    ExportsModel::new(&mut tx).require_cloud_backup(id).await?;
    Ok((tx, id))
}

#[expect(dead_code)]
#[derive(ToSchema)]
#[schema(format = Binary)]
struct BackupZip(String);

/// Download backup
///
/// Streams the ZIP file for a completed, unexpired backup. Requires
/// `deployment:backups:download`.
#[utoipa::path(
    get,
    path = "/backups/{id}/download",
    tag = "Backups",
    params(("id" = String, Path, description = "Backup ID")),
    responses(
        (status = 200, description = "Backup ZIP", body = inline(BackupZip), content_type = "application/octet-stream"),
        (status = 400, description = "Invalid backup ID, backup is not complete, or backup has expired"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Backup not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn download_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Path(id): Path<String>,
) -> Result<Response, HttpResponseError> {
    identity.require_operation(DeploymentOp::DownloadBackups)?;
    let id = parse_id(&id)?;
    let (stream, filename) = st
        .application
        .get_zip_backup(identity, request_metadata, id)
        .await?;
    Ok((
        [(header::CONTENT_TYPE, "application/octet-stream")],
        zip_export_response(stream, filename),
    )
        .into_response())
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreBackupRequest {
    /// The ID of a completed, unexpired backup.
    #[serde(alias = "exportId")]
    pub backup_id: String,
    /// If provided, restore from this deployment. Defaults to the current
    /// deployment.
    #[schema(nullable = false)]
    pub source_deployment_name: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResponse {
    /// The ID of the import. Use it to check progress and confirm the restore.
    pub import_id: String,
}

/// Restore backup
///
/// Creates an import that replaces all tables once confirmed through the import
/// API. Requires `deployment:backups:import` on each deployment involved.
/// Restoring from another deployment's backup also requires
/// `deployment:backups:download` on that deployment.
#[utoipa::path(
    post,
    path = "/backups/restore",
    tag = "Backups",
    request_body = RestoreBackupRequest,
    responses(
        (status = 200, body = RestoreBackupResponse),
        (status = 400, description = "Invalid or unrestorable backup, or unsupported restore"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Backup not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn restore_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(RestoreBackupRequest {
        backup_id,
        source_deployment_name,
    }): Json<RestoreBackupRequest>,
) -> Result<Json<RestoreBackupResponse>, HttpResponseError> {
    if source_deployment_name.is_some_and(|name| name != st.instance_name) {
        identity.require_operation(DeploymentOp::ImportBackups)?;
        return Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "CrossDeploymentRestoreUnavailable",
            "Cross-deployment restores are unavailable for this deployment.",
        ))
        .into());
    }
    Ok(Json(
        restore_local_backup(&st.application, identity, request_metadata, &backup_id).await?,
    ))
}

pub fn parse_backup_id(backup_id: &str) -> anyhow::Result<DeveloperDocumentId> {
    backup_id.parse().context(ErrorMetadata::bad_request(
        "InvalidExportId",
        "Invalid backup export id.",
    ))
}

pub fn require_deployment_backup(export: &Export) -> anyhow::Result<()> {
    anyhow::ensure!(
        export.requestor() == ExportRequestor::CloudBackup && export.component().is_root(),
        ErrorMetadata::bad_request(
            "BackupNotRestorable",
            "Only deployment-wide backups can be restored.",
        ),
    );
    Ok(())
}

pub async fn restore_local_backup(
    app: &Application<ProdRuntime>,
    identity: Identity,
    request_metadata: RequestMetadata,
    backup_id: &str,
) -> anyhow::Result<RestoreBackupResponse> {
    identity.require_operation(DeploymentOp::ImportBackups)?;
    anyhow::ensure!(
        !identity.is_acting_as_user(),
        ErrorMetadata::forbidden(
            "CloudImportForbidden",
            "Cannot restore a backup while acting as a user.",
        ),
    );
    let export_id = parse_backup_id(backup_id)?;
    anyhow::ensure!(
        !app.deployment().class.is_dedicated(),
        ErrorMetadata::bad_request(
            "DedicatedDeploymentRestoreNotSupported",
            "Contact the Convex team to restore a dedicated deployment from a physical backup.",
        ),
    );
    let mut tx = app.begin(identity.clone()).await?;
    let mut exports = ExportsModel::new(&mut tx);
    let export = exports
        .get(export_id)
        .await?
        .context(ErrorMetadata::not_found(
            "SnapshotNotFound",
            "Requested snapshot not found",
        ))?;
    let source_requested_time = f64::from(export.creation_time()) as i64;
    let export = export.into_value();
    require_deployment_backup(&export)?;
    let Export::Completed {
        zip_object_key,
        expiration_ts,
        format: ExportFormat::Zip { include_storage },
        ..
    } = export
    else {
        anyhow::bail!(ErrorMetadata::bad_request(
            "BackupNotRestorable",
            "Only completed exports can be restored.",
        ));
    };
    anyhow::ensure!(
        !exports.is_expired(expiration_ts),
        ErrorMetadata::bad_request(
            "BackupExpired",
            "This backup has expired and can no longer be restored.",
        ),
    );
    drop(tx);

    let import_id = start_stored_import(
        app,
        identity,
        request_metadata,
        ImportFormat::Zip,
        ImportMode::ReplaceAll,
        ComponentPath::root(),
        app.cloud_export_key(zip_object_key),
        ImportRequestor::Restore(RestoreSource {
            source_deployment_name: app.deployment().name.clone(),
            source_export_id: export_id.to_string(),
            source_requested_time,
            source_include_storage: Some(include_storage),
        }),
    )
    .await?;
    Ok(RestoreBackupResponse {
        import_id: import_id.to_string(),
    })
}

fn schedule_actor(identity: Identity) -> Identity {
    match identity {
        Identity::ActingUser(admin, _) => Identity::DeploymentAdmin(admin),
        identity => identity,
    }
}

fn schedule_response(schedule: &BackupSchedule) -> anyhow::Result<BackupScheduleBody> {
    Ok(BackupScheduleResponse {
        cronspec: schedule.cronspec.clone(),
        expiration_delta_secs: u64::try_from(schedule.expiration_delta_seconds)
            .context("Invalid stored backup retention")?,
        include_storage: schedule.include_storage,
        next_run: Utc
            .timestamp_nanos(schedule.next_run.into())
            .timestamp_millis(),
    }
    .into())
}

/// Get backup schedule
///
/// Returns null when no schedule is configured.
/// Requires `deployment:backups:view`.
#[utoipa::path(
    get,
    path = "/backups/schedule",
    tag = "Backups",
    responses(
        (status = 200, body = Option<PublishedBackupSchedule>),
        (status = 403, description = "Permission denied"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn get_backup_schedule(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
) -> Result<Json<Option<BackupScheduleBody>>, HttpResponseError> {
    identity.require_operation(DeploymentOp::ViewBackups)?;
    let mut tx = st.application.begin(identity).await?;
    let schedule = BackupScheduleModel::new(&mut tx).get().await?;
    Ok(Json(
        schedule
            .map(|schedule| schedule_response(&schedule))
            .transpose()?,
    ))
}

/// Set backup schedule
///
/// Creates or replaces the deployment's single schedule. Requires
/// `deployment:backups:configureSchedule`.
#[utoipa::path(
    put,
    path = "/backups/schedule",
    tag = "Backups",
    request_body = inline(SetPublishedBackupScheduleRequest),
    responses(
        (status = 200, body = PublishedBackupSchedule),
        (status = 400, description = "BadJsonBody, InvalidBackupSchedule, InvalidCronspec, ExpirationTooShort, ExpirationTooLong, or ScheduledBackupsDisabled"),
        (status = 403, description = "Permission denied"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn set_backup_schedule(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(request): Json<BackupScheduleRequest>,
) -> Result<Json<BackupScheduleBody>, HttpResponseError> {
    identity.require_operation(DeploymentOp::ConfigurePeriodicBackups)?;
    let SetBackupScheduleRequest {
        cronspec,
        expiration_delta_secs,
        include_storage,
    } = request.into_cron_request()?;
    let default_expiration = *CLOUD_BACKUP_DEFAULT_EXPIRATION;
    let expiration_delta = expiration_delta_secs
        .map(Duration::from_secs)
        .unwrap_or(default_expiration);
    if expiration_delta < default_expiration {
        Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "ExpirationTooShort",
            format!("Expiration delta must be at least {default_expiration:?}"),
        )))?;
    }
    let max_expiration = Duration::from_days(30);
    if expiration_delta > max_expiration {
        Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "ExpirationTooLong",
            format!("Expiration delta must be at most {max_expiration:?}"),
        )))?;
    }

    let is_system = identity.is_system();
    let is_acting_as_user = identity.is_acting_as_user();
    let app = &st.application;
    let mut tx = app.begin(schedule_actor(identity)).await?;
    if !is_system
        && !BackendInfoModel::new(&mut tx)
            .is_periodic_backups_enabled()
            .await?
    {
        Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "ScheduledBackupsDisabled",
            "Scheduled backups are only available on the Convex Professional, Business, and Enterprise plans. See https://www.convex.dev/plans to upgrade.",
        )))?;
    }
    let mut model = BackupScheduleModel::new(&mut tx);
    let existing_document = model.get().await?;
    let existing = existing_document.as_deref().map(|document| &**document);
    if !existing.is_some_and(|schedule| schedule.cronspec == cronspec)
        && !is_daily_or_weekly_backup_schedule(&cronspec)
    {
        return Err(anyhow::anyhow!(ErrorMetadata::bad_request(
            "InvalidCronspec",
            "Backup schedules must run daily or weekly",
        ))
        .into());
    }
    let now = app.runtime().generate_timestamp()?;
    let mut schedule = BackupSchedule {
        cronspec,
        expiration_delta_seconds: expiration_delta.as_secs() as i64,
        include_storage: include_storage.unwrap_or(true),
        next_run: existing.map_or(now, |schedule| schedule.next_run),
    };
    // An identical PUT must preserve a due run while the worker catches up.
    if let Some(existing) = existing
        && existing == &schedule
    {
        return Ok(Json(schedule_response(existing)?));
    }
    schedule.next_run = schedule.next_run_after(now).with_context(|| {
        ErrorMetadata::bad_request(
            "InvalidCronspec",
            format!(
                "The cron spec {} does not schedule a future run",
                schedule.cronspec
            ),
        )
    })?;
    // Creating a system document requires an admin or system identity.
    if is_acting_as_user && existing.is_none() {
        return Err(anyhow::anyhow!(unauthorized_error("insert_metadata")).into());
    }
    let event = (!is_system).then(|| DeploymentAuditLogEvent::SetBackupSchedule {
        previous: existing.map(Into::into),
        current: (&schedule).into(),
    });
    let response = schedule_response(&schedule)?;
    model.set(schedule).await?;
    app.commit_with_audit_log_events(
        tx,
        event.into_iter().collect(),
        request_metadata,
        "set_backup_schedule",
    )
    .await?;
    Ok(Json(response))
}

/// Disable backup schedule
///
/// Requires `deployment:backups:disableSchedule`.
#[utoipa::path(
    delete,
    path = "/backups/schedule",
    tag = "Backups",
    responses(
        (status = 200, description = "Backup scheduling disabled"),
        (status = 403, description = "Permission denied"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn delete_backup_schedule(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
) -> Result<StatusCode, HttpResponseError> {
    identity.require_operation(DeploymentOp::DisablePeriodicBackups)?;
    let app = &st.application;
    let mut tx = app.begin(schedule_actor(identity)).await?;
    let deleted = BackupScheduleModel::new(&mut tx).delete().await?;
    let event = deleted
        .filter(|_| !tx.identity().is_system())
        .map(|deleted| DeploymentAuditLogEvent::DeleteBackupSchedule {
            config: (&**deleted).into(),
        });
    app.commit_with_audit_log_events(
        tx,
        event.into_iter().collect(),
        request_metadata,
        "delete_backup_schedule",
    )
    .await?;
    Ok(StatusCode::OK)
}

pub fn platform_router<S>() -> OpenApiRouter<S>
where
    LocalAppState: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    OpenApiRouter::new()
        .routes(utoipa_axum::routes!(list_backups))
        .routes(utoipa_axum::routes!(get_backup, delete_backup))
        .routes(utoipa_axum::routes!(request_cloud_backup))
        .routes(utoipa_axum::routes!(cancel_backup))
        .routes(utoipa_axum::routes!(download_backup))
        .routes(utoipa_axum::routes!(
            get_backup_schedule,
            set_backup_schedule,
            delete_backup_schedule
        ))
        .routes(utoipa_axum::routes!(restore_backup))
}
