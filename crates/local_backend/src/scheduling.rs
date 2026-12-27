use anyhow::Context;
use axum::{
    debug_handler,
    extract::State,
    response::IntoResponse,
};
use common::{
    components::{
        CanonicalizedComponentFunctionPath,
        ComponentId,
        ComponentPath,
    },
    document::ParseDocument,
    http::{
        extract::{
            Json,
            MtState,
        },
        ExtractRequestMetadata,
        HttpResponseError,
    },
};
use errors::ErrorMetadata;
use http::StatusCode;
use model::{
    deployment_audit_log::types::DeploymentAuditLogEvent,
    scheduled_jobs::{
        types::ScheduledJobMetadata,
        SchedulerModel,
        SCHEDULED_JOBS_TABLE,
    },
};
use roles::RequireDeploymentOp;
use serde::{
    Deserialize,
    Serialize,
};
use sync_types::Timestamp;
use utoipa::ToSchema;
use value::TableNamespace;

use crate::{
    authentication::ExtractIdentity,
    parse::parse_document_id,
    LocalAppState,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelAllJobsRequest {
    /// component_id is the current component in which we will cancel all jobs.
    pub component_id: Option<String>,
    /// component_path and udf_path are an optional filter for the function that
    /// is scheduled. component_path need not match component_id, which can
    /// happen if a function is scheduled from a different component.
    pub component_path: Option<String>,
    pub udf_path: Option<String>,

    // Optional inclusive lower bound for the row's `startTs`.
    pub start_next_ts: Option<u64>,
    // Optional exclusive upper bound for the row's `startTs`.
    pub end_next_ts: Option<u64>,
}

#[debug_handler]
pub async fn cancel_all_jobs(
    State(st): State<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(CancelAllJobsRequest {
        component_id,
        udf_path,
        component_path,
        start_next_ts,
        end_next_ts,
    }): Json<CancelAllJobsRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::WriteData)?;

    let udf_path = udf_path
        .map(|p| p.parse())
        .transpose()
        .context(ErrorMetadata::bad_request(
            "InvaildUdfPath",
            "CancelAllJobs requires an optional canonicalized UdfPath",
        ))?;
    let component_id = ComponentId::deserialize_from_string(component_id.as_deref())?;
    let path = match udf_path {
        None => None,
        Some(udf_path) => Some(CanonicalizedComponentFunctionPath {
            component: ComponentPath::deserialize(component_path.as_deref())?,
            udf_path,
        }),
    };
    let start_next_ts =
        start_next_ts
            .map(Timestamp::try_from)
            .transpose()
            .context(ErrorMetadata::bad_request(
                "InvalidStartNextTs",
                "start_next_ts must be a valid timestamp",
            ))?;
    let end_next_ts =
        end_next_ts
            .map(Timestamp::try_from)
            .transpose()
            .context(ErrorMetadata::bad_request(
                "InvalidEndNextTs",
                "end_next_ts must be a valid timestamp",
            ))?;
    st.application
        .cancel_all_jobs(
            component_id,
            path,
            identity,
            request_metadata,
            start_next_ts,
            end_next_ts,
        )
        .await?;

    Ok(StatusCode::OK)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelJobRequest {
    pub id: String,
    pub component_id: Option<String>,
}

#[debug_handler]
pub async fn cancel_job(
    State(st): State<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(cancel_job_request): Json<CancelJobRequest>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::WriteData)?;
    let component_id =
        ComponentId::deserialize_from_string(cancel_job_request.component_id.as_deref())?;
    st.application
        .execute_with_audit_log_events_and_occ_retries(
            identity.clone(),
            request_metadata,
            "cancel_job",
            |tx| {
                async {
                    let namespace = TableNamespace::from(component_id);
                    let id = parse_document_id(
                        &cancel_job_request.id,
                        &tx.table_mapping().namespace(namespace),
                        &SCHEDULED_JOBS_TABLE,
                    )?;

                    let function_path = tx.get(id).await?.and_then(|doc| {
                        let job: common::document::ParsedDocument<ScheduledJobMetadata> =
                            doc.parse().ok()?;
                        Some(job.path.udf_path.to_string())
                    });
                    let mut model = SchedulerModel::new(tx, namespace);
                    model.cancel(id).await?;
                    let component = tx.must_component_path(component_id)?;
                    Ok((
                        (),
                        vec![DeploymentAuditLogEvent::CancelScheduledFunction {
                            component_id: component_id.serialize_to_string(),
                            component,
                            scheduled_function_id: cancel_job_request.id.clone(),
                            function_path,
                        }],
                    ))
                }
                .into()
            },
        )
        .await?;

    Ok(StatusCode::OK)
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteScheduledFunctionsTableRequest {
    pub component_id: Option<String>,
}

#[utoipa::path(
    post,
    path = "/delete_scheduled_functions_table",
    request_body = DeleteScheduledFunctionsTableRequest,
    responses((status = 200))
)]
pub async fn delete_scheduled_functions_table(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(DeleteScheduledFunctionsTableRequest { component_id }): Json<
        DeleteScheduledFunctionsTableRequest,
    >,
) -> Result<impl IntoResponse, HttpResponseError> {
    let component_id = ComponentId::deserialize_from_string(component_id.as_deref())?;
    st.application
        .delete_scheduled_jobs_table(identity, request_metadata, component_id)
        .await?;
    Ok(StatusCode::OK)
}

#[cfg(test)]
mod tests {
    use std::{
        num::NonZeroU32,
        sync::Arc,
        time::Duration,
    };

    use clusters::DbDriverTag;
    use common::{
        backoff::Backoff,
        components::{
            CanonicalizedComponentFunctionPath,
            ComponentPath,
        },
        execution_context::{
            ExecutionContext,
            RequestContext,
        },
        knobs::INDEX_CACHE_SIZE,
        runtime::UnixTimestamp,
        shutdown::ShutdownSignal,
        types::FunctionCaller,
        RequestId,
    };
    use database::Database;
    use db_connection::{
        connect_persistence,
        ConnectPersistenceFlags,
    };
    use errors::{
        ErrorMetadata,
        OccInfo,
    };
    use governor::Quota;
    use indexing::index_cache::IndexCache;
    use keybroker::Identity;
    use model::{
        initialize_application_system_tables,
        scheduled_jobs::SchedulerModel,
        virtual_system_mapping,
    };
    use runtime::prod::ProdRuntime;
    use search::searcher::InProcessSearcher;
    use value::{
        ConvexArray,
        TableNamespace,
    };

    async fn setup_test_database(rt: ProdRuntime) -> anyhow::Result<Database<ProdRuntime>> {
        let (shutdown_tx, _shutdown_rx) = tokio::sync::oneshot::channel();
        let shutdown_signal = ShutdownSignal::new(shutdown_tx);
        let persistence = connect_persistence(
            DbDriverTag::Sqlite,
            ":memory:",
            ConnectPersistenceFlags {
                require_ssl: false,
                allow_read_only: false,
                skip_index_creation: true,
            },
            "test-instance",
            None,
            rt.clone(),
            shutdown_signal.clone(),
        )
        .await?;
        let searcher = Arc::new(InProcessSearcher::new(rt.clone())?);
        let (deleted_tablet_tx, _deleted_tablet_rx) = tokio::sync::mpsc::channel(16);
        let database = Database::load(
            persistence,
            rt.clone(),
            searcher,
            shutdown_signal,
            virtual_system_mapping().clone(),
            IndexCache::new(*INDEX_CACHE_SIZE).new_handle(),
            Arc::new(common::runtime::new_rate_limiter(
                rt,
                Quota::per_second(NonZeroU32::new(1000).unwrap()),
            )),
            deleted_tablet_tx,
            "test-instance".to_string(),
        )
        .await?;
        initialize_application_system_tables(&database).await?;
        Ok(database)
    }

    #[test]
    fn test_wait_for_occ_retry_waits_for_winning_write_ts() -> anyhow::Result<()> {
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let rt = ProdRuntime::new(&tokio_rt);
        tokio_rt.block_on(async move {
            let database = setup_test_database(rt.clone()).await?;
            let before_ts = *database.now_ts_for_reads();
            let pending_write_ts = before_ts.succ()?;
            let occ_err: anyhow::Error = ErrorMetadata::user_occ(
                Some(OccInfo {
                    table_name: Some("items".to_string()),
                    document_id: None,
                    write_source: Some("tasks.js:fill".to_string()),
                    component_path: None,
                    retry_count: None,
                }),
                None,
                Some(u64::from(pending_write_ts)),
            )
            .into();

            let db_wait = database.clone();
            let (done_tx, mut done_rx) = tokio::sync::oneshot::channel();
            let _wait_handle = tokio::spawn(async move {
                let mut backoff = Backoff::new(Duration::ZERO, Duration::ZERO);
                db_wait.wait_for_occ_retry(&mut backoff, &occ_err).await;
                let _ = done_tx.send(());
            });

            // Must still be waiting while the winning commit's timestamp is not yet
            // observable.
            assert!(
                tokio::time::timeout(Duration::from_millis(30), &mut done_rx)
                    .await
                    .is_err()
            );

            // Publishing a write commit advances `snapshot_manager` to >=
            // `pending_write_ts`.
            let mut tx = database.begin(Identity::system()).await?;
            let path = CanonicalizedComponentFunctionPath {
                component: ComponentPath::root(),
                udf_path: "tasks:check".parse()?,
            };
            let caller = FunctionCaller::HttpEndpoint;
            let exec_ctx = ExecutionContext::new(
                RequestContext::new_for_system_request(RequestId::new()),
                &caller,
            );
            SchedulerModel::new(&mut tx, TableNamespace::Global)
                .schedule(
                    path,
                    ConvexArray::empty(),
                    UnixTimestamp::from_millis(0),
                    exec_ctx,
                )
                .await?;
            let committed_ts = database.commit(tx, "winning_commit").await?;
            assert!(committed_ts >= pending_write_ts);

            tokio::time::timeout(Duration::from_secs(2), done_rx).await??;

            // A subsequent retry transaction begins at a snapshot observing the winning
            // commit.
            let retry_tx = database.begin(Identity::system()).await?;
            assert!(*retry_tx.begin_timestamp() >= pending_write_ts);

            // Already-observable OCC write_ts and non-OCC errors return immediately.
            let mut backoff = Backoff::new(Duration::ZERO, Duration::ZERO);
            let stale_occ: anyhow::Error =
                ErrorMetadata::system_occ(Some(u64::from(committed_ts)), None).into();
            tokio::time::timeout(
                Duration::from_millis(50),
                database.wait_for_occ_retry(&mut backoff, &stale_occ),
            )
            .await?;

            let non_occ = anyhow::anyhow!("transient system error");
            tokio::time::timeout(
                Duration::from_millis(50),
                database.wait_for_occ_retry(&mut backoff, &non_occ),
            )
            .await?;

            Ok(())
        })
    }
}
