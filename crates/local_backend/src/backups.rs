use std::time::Duration;

use anyhow::Context;
use application::ExportRequest;
use axum::response::IntoResponse;
use chrono::{
    TimeZone,
    Utc,
};
use common::{
    components::ComponentId,
    http::{
        extract::{
            Json,
            MtState,
        },
        ExtractRequestMetadata,
        HttpResponseError,
    },
    knobs::CLOUD_BACKUP_DEFAULT_EXPIRATION,
    runtime::Runtime,
    types::{
        BackupScheduleResponse,
        RequestCloudExportResponse,
        SetBackupScheduleRequest,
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
    exports::types::ExportFormat,
};
use roles::RequireDeploymentOp;
use serde::Deserialize;

use crate::{
    authentication::ExtractIdentity,
    LocalAppState,
};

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

pub async fn get_backup_schedule(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
) -> Result<Json<Option<BackupScheduleResponse>>, HttpResponseError> {
    identity.require_operation(DeploymentOp::ViewBackups)?;
    let mut tx = st.application.begin(identity).await?;
    let Some(schedule) = BackupScheduleModel::new(&mut tx).get().await? else {
        return Ok(Json(None));
    };
    Ok(Json(Some(BackupScheduleResponse {
        cronspec: schedule.cronspec.clone(),
        expiration_delta_secs: u64::try_from(schedule.expiration_delta_seconds)
            .context("Invalid stored backup retention")?,
        include_storage: schedule.include_storage,
        next_run: Utc
            .timestamp_nanos(schedule.next_run.into())
            .timestamp_millis(),
    })))
}

pub async fn set_backup_schedule(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(SetBackupScheduleRequest {
        cronspec,
        expiration_delta_secs,
        include_storage,
    }): Json<SetBackupScheduleRequest>,
) -> Result<StatusCode, HttpResponseError> {
    identity.require_operation(DeploymentOp::ConfigurePeriodicBackups)?;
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
    if existing == Some(&schedule) {
        return Ok(StatusCode::OK);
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
    model.set(schedule).await?;
    app.commit_with_audit_log_events(
        tx,
        event.into_iter().collect(),
        request_metadata,
        "set_backup_schedule",
    )
    .await?;
    Ok(StatusCode::OK)
}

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
