use std::time::Duration;

use anyhow::Context;
use application::ExportRequest;
use axum::{
    extract::FromRef,
    response::IntoResponse,
};
use chrono::{
    TimeZone,
    Utc,
};
use common::{
    components::ComponentId,
    document::ParsedDocument,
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
        Backup,
        BackupBase,
        BackupScheduleBody,
        BackupScheduleRequest,
        BackupScheduleResponse,
        PublishedBackupSchedule,
        RequestCloudExportResponse,
        SetBackupScheduleRequest,
        SetPublishedBackupScheduleRequest,
    },
};
use database::unauthorized_error;
use errors::ErrorMetadata;
use http::StatusCode;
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
        },
        ExportsModel,
    },
};
use roles::RequireDeploymentOp;
use serde::{
    Deserialize,
    Serialize,
};
use utoipa::{
    IntoParams,
    ToSchema,
};
use utoipa_axum::router::OpenApiRouter;

use crate::{
    authentication::ExtractIdentity,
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

/// List cloud backups
///
/// Backups are returned newest first. Completed backups are visible until
/// they expire. Failed and canceled backups are visible for 30 days by default.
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

/// Get a cloud backup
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
    let id = id.parse().context(ErrorMetadata::bad_request(
        "InvalidBackupId",
        "Invalid backup ID",
    ))?;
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
        Export::Requested { expiration_ts, .. } => Backup::Requested {
            base,
            expiration_time: millis(expiration_ts),
        },
        Export::InProgress {
            start_ts,
            expiration_ts,
            progress_message,
            ..
        } => Backup::InProgress {
            base,
            start_time: millis(start_ts.into()),
            expiration_time: millis(expiration_ts),
            progress_message,
        },
        Export::Completed {
            start_ts,
            complete_ts,
            expiration_ts,
            size,
            ..
        } => Backup::Complete {
            base,
            start_time: millis(start_ts.into()),
            completed_time: millis(complete_ts.into()),
            expiration_time: millis(expiration_ts),
            size_bytes: size,
        },
        Export::Failed {
            start_ts,
            failed_ts,
            ..
        } => Backup::Failed {
            base,
            start_time: millis(start_ts.into()),
            failed_time: millis(failed_ts.into()),
        },
        Export::Canceled {
            start_ts,
            canceled_ts,
            ..
        } => Backup::Canceled {
            base,
            start_time: start_ts.map(|ts| millis(ts.into())),
            canceled_time: millis(canceled_ts.into()),
        },
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestCloudBackup {
    include_storage: bool,
}

#[fastrace::trace]
pub async fn request_cloud_backup(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    payload: Option<Json<RequestCloudBackup>>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let include_storage = payload
        .map(|Json(request)| request.include_storage)
        .unwrap_or(true);
    let snapshot_id = st
        .application
        .request_export(
            identity,
            request_metadata,
            ExportFormat::Zip { include_storage },
            ComponentId::Root,
            ExportRequest::CloudBackup,
        )
        .await?;
    Ok(Json(RequestCloudExportResponse {
        snapshot_id: snapshot_id.to_string(),
    }))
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

/// Get the deployment's backup schedule
///
/// Returns null when no schedule is configured.
/// Requires `deployment:backups:view`.
#[utoipa::path(
    get,
    path = "/backups/schedule",
    tags = ["Backups", "alpha"],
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

/// Set the deployment's backup schedule
///
/// Creates or replaces the deployment's single schedule. Requires
/// `deployment:backups:configurePeriodic`.
#[utoipa::path(
    put,
    path = "/backups/schedule",
    tags = ["Backups", "alpha"],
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

/// Disable the deployment's backup schedule
///
/// Requires `deployment:backups:disablePeriodic`.
#[utoipa::path(
    delete,
    path = "/backups/schedule",
    tags = ["Backups", "alpha"],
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
        .routes(utoipa_axum::routes!(get_backup))
        .routes(utoipa_axum::routes!(
            get_backup_schedule,
            set_backup_schedule,
            delete_backup_schedule
        ))
}
