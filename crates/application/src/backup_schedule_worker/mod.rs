use std::{
    future::pending,
    time::Duration,
};

use common::{
    backoff::Backoff,
    components::ComponentId,
    errors::report_error,
    execution_context::RequestMetadata,
    log_streaming::LogSender,
    runtime::Runtime,
    types::is_daily_or_weekly_backup_schedule,
};
use database::{
    Database,
    Transaction,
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
            ExportFormat,
            ExportRequestor,
        },
        ExportsModel,
    },
};
use sync_types::Timestamp;
use value::DeveloperDocumentId;

use self::metrics::log_scheduled_backup_lag;
use crate::Application;

mod metrics;
pub(super) async fn run<RT: Runtime>(rt: RT, database: Database<RT>, log_sender: impl LogSender) {
    let mut backoff = Backoff::new(Duration::from_secs(1), Duration::from_mins(5));
    loop {
        match run_once(&rt, &database, &log_sender).await {
            Ok(()) => backoff.reset(),
            Err(error) => {
                report_error(&mut error.context("Scheduled backup worker failed")).await;
                let delay = backoff.fail(&mut rt.rng());
                rt.wait(delay).await;
            },
        }
    }
}

async fn run_once<RT: Runtime>(
    rt: &RT,
    database: &Database<RT>,
    log_sender: &dyn LogSender,
) -> anyhow::Result<()> {
    let mut tx = database.begin_system().await?;
    let schedule = BackupScheduleModel::new(&mut tx).get().await?;
    if let Some(schedule) = &schedule
        && !is_daily_or_weekly_backup_schedule(&schedule.cronspec)
    {
        metrics::log_custom_backup_schedule_read();
    }
    let now = rt.generate_timestamp()?;
    if let Some(schedule) = &schedule
        && schedule.next_run <= now
    {
        let event = issue_backup(&mut tx, schedule, now).await?;
        Application::commit_audit_events(
            database,
            log_sender,
            tx,
            event.into_iter().collect(),
            None,
            RequestMetadata::system(),
            "scheduled_backup",
        )
        .await?;
        log_scheduled_backup_lag(now - schedule.next_run);
        return Ok(());
    }

    let token = tx.into_token()?;
    tokio::select! {
        result = database.subscribe_and_wait_for_invalidation(token) => { result?; },
        () = async {
            match schedule {
                Some(schedule) => rt.wait(schedule.next_run - now).await,
                None => pending().await,
            }
        } => {},
    }
    Ok(())
}

async fn issue_backup<RT: Runtime>(
    tx: &mut Transaction<RT>,
    schedule: &BackupSchedule,
    now: Timestamp,
) -> anyhow::Result<Option<DeploymentAuditLogEvent>> {
    // Advance from now so a worker catching up fires at most one missed run.
    BackupScheduleModel::new(tx)
        .set(BackupSchedule {
            next_run: schedule.next_run_after(now)?,
            ..schedule.clone()
        })
        .await?;

    if !BackendInfoModel::new(tx)
        .is_periodic_backups_enabled()
        .await?
    {
        return Ok(None);
    }

    let Some(expiration_ts) = u64::try_from(schedule.expiration_delta_seconds)
        .ok()
        .and_then(|seconds| seconds.checked_mul(1_000_000_000))
        .and_then(|nanos| now.add(Duration::from_nanos(nanos)).ok())
    else {
        tracing::warn!(
            expiration_delta_seconds = schedule.expiration_delta_seconds,
            "Skipping scheduled backup with unsupported expiration"
        );
        return Ok(None);
    };

    let mut exports = ExportsModel::new(tx);
    if exports.latest_requested().await?.is_some() || exports.latest_in_progress().await?.is_some()
    {
        return Ok(None);
    }
    let format = ExportFormat::Zip {
        include_storage: schedule.include_storage,
    };
    let component = ComponentId::Root;
    let requestor = ExportRequestor::CloudBackup;
    let id = exports
        .insert_requested(format, requestor, Some(expiration_ts.into()))
        .await?;
    Ok(Some(DeploymentAuditLogEvent::RequestExport {
        id: DeveloperDocumentId::from(id).encode(),
        component_id: component.serialize_to_string(),
        component: tx.must_component_path(component)?,
        format: format.audit_log_format().to_string(),
        requestor: requestor.usage_tag().to_string(),
    }))
}
