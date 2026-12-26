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
        collections::BTreeMap,
        num::NonZeroU32,
        sync::Arc,
    };

    use application::scheduled_jobs::{
        complete_and_commit_scheduled_mutation,
        ScheduledMutationCommit,
    };
    use clusters::DbDriverTag;
    use common::{
        components::{
            CanonicalizedComponentFunctionPath,
            ComponentPath,
        },
        document::ParseDocument,
        execution_context::{
            ExecutionContext,
            RequestContext,
        },
        identity::InertIdentity,
        knobs::{
            INDEX_CACHE_SIZE,
            TRANSACTION_MAX_READ_SET_INTERVALS,
        },
        pause::PauseClient,
        query_journal::QueryJournal,
        runtime::UnixTimestamp,
        shutdown::ShutdownSignal,
        types::FunctionCaller,
        RequestId,
    };
    use database::{
        Database,
        ReadSet,
        TransactionReadSize,
    };
    use db_connection::{
        connect_persistence,
        ConnectPersistenceFlags,
    };
    use errors::ErrorMetadataAnyhowExt;
    use governor::Quota;
    use indexing::index_cache::IndexCache;
    use keybroker::Identity;
    use model::{
        initialize_application_system_tables,
        scheduled_jobs::{
            types::{
                ScheduledJobMetadata,
                ScheduledJobState,
            },
            SchedulerModel,
        },
        virtual_system_mapping,
    };
    use runtime::prod::ProdRuntime;
    use search::searcher::InProcessSearcher;
    use sync_types::types::SerializedArgs;
    use udf::{
        validation::ValidatedUdfOutcome,
        SyscallTrace,
    };
    use value::{
        ConvexArray,
        JsonPackedValue,
        PendingValue,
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
    fn test_scheduled_mutation_succeeds_at_read_limit() -> anyhow::Result<()> {
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let rt = ProdRuntime::new(&tokio_rt);
        tokio_rt.block_on(async move {
            let database = setup_test_database(rt.clone()).await?;
            let namespace = TableNamespace::Global;
            let path = CanonicalizedComponentFunctionPath {
                component: ComponentPath::root(),
                udf_path: "repro:spend".parse()?,
            };
            let caller = FunctionCaller::HttpEndpoint;
            let exec_ctx = ExecutionContext::new(
                RequestContext::new_for_system_request(RequestId::new()),
                &caller,
            );

            let mut tx0 = database.begin(Identity::system()).await?;
            let job_id = SchedulerModel::new(&mut tx0, namespace)
                .schedule(
                    path.clone(),
                    ConvexArray::empty(),
                    UnixTimestamp::from_millis(0),
                    exec_ctx.clone(),
                )
                .await?;
            database.commit(tx0, "schedule_test_job").await?;

            // Replicate pre-execution reads + user mutation using all configured reads.
            let max_reads = *TRANSACTION_MAX_READ_SET_INTERVALS;
            let mut tx_err = database.begin(Identity::system()).await?;
            let begin_ts = *tx_err.begin_timestamp();
            tx_err.get(job_id).await?;
            tx_err.apply_function_runner_tx(
                begin_ts,
                ReadSet::empty(),
                max_reads,
                TransactionReadSize::default(),
                TransactionReadSize::default(),
                vec![],
                BTreeMap::new(),
                BTreeMap::new(),
            )?;

            // Without `with_unbounded_database_queries`, completing hits TooManyReads.
            let err = SchedulerModel::new(&mut tx_err, namespace)
                .complete(job_id, ScheduledJobState::Success)
                .await
                .unwrap_err();
            assert!(err.is_deterministic_user_error());
            assert_eq!(err.short_msg(), "TooManyReads");

            // `with_unbounded_database_queries` allows completion and restores the limit.
            tx_err
                .with_unbounded_database_queries(async |tx| {
                    SchedulerModel::new(tx, namespace)
                        .complete(job_id, ScheduledJobState::Success)
                        .await
                })
                .await?;
            let restored_err = tx_err.get(job_id).await.unwrap_err();
            assert_eq!(restored_err.short_msg(), "TooManyReads");
            drop(tx_err);

            // Transition job to InProgress in its own tx before function execution.
            let mut tx_start = database.begin(Identity::system()).await?;
            let doc = tx_start.get(job_id).await?.expect("job exists");
            let mut in_progress: ScheduledJobMetadata =
                ParseDocument::<ScheduledJobMetadata>::parse(doc)?.into_value();
            in_progress.state = ScheduledJobState::InProgress {
                request_id: RequestId::new(),
                execution_id: exec_ctx.execution_id,
            };
            SchedulerModel::new(&mut tx_start, namespace)
                .replace(job_id, in_progress)
                .await?;
            database.commit(tx_start, "start_test_job").await?;

            // End-to-end `complete_and_commit_scheduled_mutation` commits Success.
            let mut tx = database.begin(Identity::system()).await?;
            let begin_ts = *tx.begin_timestamp();
            let _ = tx.get(job_id).await?.expect("job exists");
            tx.apply_function_runner_tx(
                begin_ts,
                ReadSet::empty(),
                max_reads,
                TransactionReadSize::default(),
                TransactionReadSize::default(),
                vec![],
                BTreeMap::new(),
                BTreeMap::new(),
            )?;

            let mut outcome = ValidatedUdfOutcome {
                path: path.clone(),
                arguments: SerializedArgs::from_args(vec![])?,
                identity: InertIdentity::System,
                rng_seed: [0u8; 32],
                observed_rng: false,
                unix_timestamp: UnixTimestamp::from_millis(0),
                observed_time: false,
                log_lines: vec![].into(),
                journal: QueryJournal::new(),
                result: Ok(JsonPackedValue::pack(PendingValue::from_uncommitted_json(
                    serde_json::Value::Null,
                )?)),
                syscall_trace: SyscallTrace::default(),
                udf_server_version: None,
                mutation_queue_length: None,
                memory_in_mb: 0,
                user_execution_time: None,
            };

            let commit_status = complete_and_commit_scheduled_mutation(
                &database,
                &PauseClient::new(),
                tx,
                job_id,
                namespace,
                path,
                &mut outcome,
            )
            .await?;
            assert!(matches!(commit_status, ScheduledMutationCommit::Committed));
            assert!(outcome.result.is_ok());

            let mut tx_verify = database.begin(Identity::system()).await?;
            let completed_doc = tx_verify.get(job_id).await?.expect("job still exists");
            let completed: ScheduledJobMetadata =
                ParseDocument::<ScheduledJobMetadata>::parse(completed_doc)?.into_value();
            assert_eq!(completed.state, ScheduledJobState::Success);

            Ok(())
        })
    }
}
