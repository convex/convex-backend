#![feature(try_blocks)]
#![feature(try_blocks_heterogeneous)]
#![feature(stmt_expr_attributes)]
#![feature(iterator_try_collect)]
#![feature(coroutines)]
#![feature(duration_constructors)]
#![feature(never_type)]

use std::{
    collections::{
        BTreeMap,
        BTreeSet,
        HashSet,
    },
    iter,
    ops::Bound,
    sync::Arc,
    time::{
        Duration,
        SystemTime,
        UNIX_EPOCH,
    },
};

use ::exports::interface::ExportProvider;
use ::integrations::{
    LogManager,
    LogManagerClient,
};
use airbyte_import::{
    AirbyteRecord,
    PrimaryKey,
    ValidatedAirbyteStream,
};
use anyhow::Context;
use audit_logging::AuditLogClient;
use authentication::{
    application_auth::ApplicationAuth,
    validate_id_token,
    AuthIdToken,
};
use aws_s3::storage::S3Storage;
use bytes::Bytes;
use chrono::{
    DateTime,
    Utc,
};
use common::{
    auth::{
        AuthConfig,
        AuthInfo,
    },
    bootstrap_model::{
        components::{
            definition::EnvVarValidator,
            handles::FunctionHandle,
        },
        index::{
            database_index::IndexedFields,
            index_validation_error,
            IndexConfig,
            IndexMetadata,
        },
        schema::{
            invalid_schema_id,
            parse_schema_id,
            SchemaState,
        },
    },
    components::{
        CanonicalizedComponentFunctionPath,
        CanonicalizedComponentModulePath,
        ComponentDefinitionId,
        ComponentDefinitionPath,
        ComponentId,
        ComponentPath,
        PublicFunctionPath,
        Reference,
        Resource,
    },
    document::{
        DocumentUpdate,
        PackedDocument,
        ParseDocument,
        ParsedDocument,
        CREATION_TIME_FIELD_PATH,
    },
    errors::{
        report_error,
        JsError,
    },
    execution_context::RequestMetadata,
    http::{
        fetch::FetchClient,
        RequestDestination,
    },
    index::IndexKeyBytes,
    interval::Interval,
    knobs::{
        APPLICATION_MAX_CONCURRENT_UPLOADS,
        CLOUD_BACKUP_DEFAULT_EXPIRATION,
        ENABLE_INDEX_BACKFILL,
        ENV_VAR_LIMIT,
        ENV_VAR_TOTAL_SIZE_LIMIT,
        MAX_JOBS_CANCEL_BATCH,
        MAX_USER_MODULES,
    },
    log_lines::LogLines,
    log_streaming::{
        LogEvent,
        LogSender,
        StructuredLogEvent,
    },
    paths::FieldPath,
    persistence::Persistence,
    query::{
        CursorPosition,
        IndexRange,
        IndexRangeExpression,
        Order,
    },
    query_journal::QueryJournal,
    runtime::{
        JoinSet,
        Runtime,
        UnixTimestamp,
    },
    schemas::{
        DatabaseSchema,
        TableDefinition,
    },
    shutdown::ShutdownSignal,
    try_anyhow,
    types::{
        env_var_limit_met,
        env_var_name_not_unique,
        env_var_total_size,
        env_var_total_size_limit_met,
        AllowedVisibility,
        AttributionClaims,
        ConvexOrigin,
        ConvexSite,
        DeploymentMetadata,
        EnvVarName,
        EnvVarValue,
        FullyQualifiedObjectKey,
        FunctionCaller,
        IndexId,
        IndexName,
        IndexRef,
        MemberId,
        ModuleEnvironment,
        NodeDependency,
        ObjectKey,
        QueryInvocation,
        RawDeploymentCredential,
        RepeatableTimestamp,
        TableName,
        Timestamp,
        UdfType,
    },
    RequestContext,
    RequestId,
};
use cron_jobs::CronJobExecutor;
use database::{
    BootstrapComponentsModel,
    Database,
    IndexModel,
    IndexWorker,
    OccRetryStats,
    ResolvedQuery,
    SchemaModel,
    Snapshot,
    TableModel,
    TableShapes,
    Token,
    Transaction,
    UserFacingModel,
    WriteSource,
    MAX_OCC_FAILURES,
};
use either::Either;
use errors::{
    ErrorMetadata,
    ErrorMetadataAnyhowExt,
};
use events::usage::UsageEventLogger;
use fastrace::{
    collector::SpanContext,
    func_path,
    future::FutureExt,
    Span,
};
use file_storage::{
    FileStorage,
    FileStream,
};
use function_runner::FunctionRunner;
use futures::stream::BoxStream;
use headers::{
    ContentLength,
    ContentType,
};
use http_client::{
    CachedHttpClient,
    ClientPurpose,
};
use keybroker::{
    AdminIdentity,
    AdminIdentityPrincipal,
    AllowedOps,
    DeploymentOp,
    ExportDownloadActor,
    Identity,
    KeyBroker,
};
use managed_export_worker::S3ExportWorker;
use maplit::{
    btreemap,
    btreeset,
};
use model::{
    airbyte_import::{
        AirbyteImportModel,
        AIRBYTE_PRIMARY_KEY_INDEX_DESCRIPTOR,
    },
    audit_log_config::AuditLogConfigModel,
    auth::AuthInfoModel,
    backend_info::BackendInfoModel,
    backend_state::BackendStateModel,
    canonical_urls::{
        types::CanonicalUrl,
        CanonicalUrlsModel,
    },
    components::{
        config::ComponentConfigModel,
        handles::FunctionHandlesModel,
        types::ProjectConfig,
        ComponentsModel,
    },
    config::{
        module_loader::{
            ModuleLoader,
            UncachedModuleLoader,
        },
        types::{
            ConfigFile,
            ConfigMetadata,
            ModuleConfig,
            AUTH_CONFIG_FILE_NAME,
        },
        ConfigModel,
    },
    database_globals::{
        types::StorageTagInitializer,
        DatabaseGlobalsModel,
    },
    deployment_audit_log::{
        types::{
            DeploymentAuditLogEntry,
            DeploymentAuditLogEvent,
        },
        DeploymentAuditLogModel,
    },
    environment_variables::{
        detection::detect_visibility,
        types::{
            EnvVarVisibility,
            EnvironmentVariable,
        },
        EnvironmentVariablesModel,
    },
    exports::{
        types::{
            Export,
            ExportFormat,
            ExportRequestor,
        },
        ExportsModel,
    },
    external_packages::{
        types::{
            ExternalDepsPackage,
            ExternalDepsPackageId,
        },
        ExternalPackagesModel,
    },
    file_storage::{
        types::FileStorageEntry,
        FileStorageId,
        FileStorageModel,
    },
    fivetran_import::{
        constants::FIVETRAN_PRIMARY_KEY_INDEX_DESCRIPTOR,
        BatchWriteRow,
        DeleteType,
        FivetranImportModel,
    },
    migrations::MigrationWorker,
    modules::{
        module_versions::{
            AnalyzedModule,
            Visibility,
        },
        types::ModuleMetadata,
        ModuleModel,
    },
    scheduled_jobs::{
        args::ScheduledJobArgsTable,
        ScheduledJobsTable,
        SchedulerModel,
    },
    session_requests::types::SessionRequestIdentifier,
    snapshot_imports::types::{
        ImportFormat,
        ImportMode,
        ImportRequestor,
    },
    source_packages::{
        types::{
            NodeVersion,
            PackageSize,
            PushSourcePackages,
            SourcePackage,
            SourcePackageEnvironment,
        },
        upload_download::upload_package,
        SourcePackageModel,
    },
    udf_config::{
        types::UdfConfig,
        UdfConfigModel,
    },
    usage_limits::UsageLimitsModel,
};
use node_executor::NodeActions;
use parking_lot::{
    Mutex,
    RwLock,
};
use rand::Rng;
use roles::RequireDeploymentOp;
use scheduled_jobs::ScheduledJobRunner;
use schema_worker::SchemaWorker;
use search::{
    searcher::{
        Searcher,
        SegmentTermMetadataFetcher,
    },
    TextSearchResults,
};
use search_index_workers::{
    FastForwardIndexWorker,
    SearchIndexWorkers,
};
use semver::Version;
use short_future::ShortBoxFuture;
use snapshot_import::start_stored_import;
use storage::{
    BufferedUpload,
    ClientDrivenUploadPartToken,
    ClientDrivenUploadToken,
    LocalDirStorage,
    Storage,
    StorageExt,
    StorageGetStream,
    StorageUseCase,
    Upload,
};
use sync_types::{
    identifier::Identifier,
    types::SerializedArgs,
    AuthenticationToken,
    CanonicalizedModulePath,
    CanonicalizedUdfPath,
    FunctionName,
    SerializedQueryJournal,
};
use system_table_cleanup::SystemTableCleanupWorker;
use table_summary_worker::TableSummaryWorker;
use tokio::sync::{
    oneshot,
    Semaphore,
};
use udf::{
    environment::{
        system_env_var_overrides,
        CONVEX_ORIGIN,
        CONVEX_SITE,
    },
    HttpActionRequest,
    HttpActionResponseStreamer,
    HttpActionResult,
};
use usage_gauges_tracking_worker::UsageGaugesTrackingWorker;
use usage_limits::{
    UsageLimitNotifier,
    UsageLimitRecorder,
    UsageLimitWorker,
    UsageMeter,
};
use usage_tracking::{
    FunctionUsageStats,
    FunctionUsageTracker,
    UsageCounter,
};
use value::{
    id_v6::DeveloperDocumentId,
    sha256::Sha256Digest,
    JsonPackedValue,
    Namespace,
    ResolvedDocumentId,
    TableNamespace,
    TabletId,
};
use vector::{
    PublicVectorSearchQueryResult,
    VectorSearch,
};

use crate::{
    application_function_runner::ApplicationFunctionRunner,
    exports::worker::ExportWorker,
    function_log::{
        FunctionEntriesLog,
        FunctionExecutionLog,
        FunctionMetricsLog,
    },
    log_visibility::LogVisibility,
    redaction::{
        RedactedJsError,
        RedactedLogLines,
    },
    snapshot_import::{
        clear_tables,
        SnapshotImportWorker,
    },
};

pub mod ai_gateway_jwt;
pub mod airbyte_import;
mod analytics;
pub mod api;
pub mod app_metric_seed;
pub mod application_function_runner;
mod audit_log_config;
pub mod audit_logging;
mod backend_info;
mod backup_schedule_worker;
mod cache;
pub mod cron_jobs;
pub mod deploy_config;
pub mod deployment_state;
mod execute_query_timestamp;
mod exports;
pub mod function_log;
pub mod integration_runtime_jwt;
pub mod integrations;
pub mod log_visibility;
mod metrics;
pub mod redaction;
pub mod scheduled_jobs;
mod schema_worker;
pub mod snapshot_import;
mod source_map_cache;
mod streaming_export;
mod system_table_cleanup;
mod table_summary_worker;
pub mod valid_identifier;
mod worker_handles;

pub use crate::{
    cache::QueryCache,
    source_map_cache::SourceMapCache,
};
use crate::{
    metrics::{
        log_external_deps_package,
        log_source_package_size_bytes_total,
    },
    worker_handles::WorkerHandles,
};

pub struct AuditedCommit {
    pub ts: Timestamp,
    pub occ_retry_stats: OccRetryStats,
}

pub struct ConfigMetadataAndSchema {
    pub config_metadata: ConfigMetadata,
    pub schema: Option<DatabaseSchema>,
}

#[derive(Clone)]
pub struct ApplyConfigArgs {
    pub auth_module: Option<ModuleConfig>,
    pub config_file: ConfigFile,
    pub schema_id: Option<String>,
    pub modules: Vec<ModuleConfig>,
    pub udf_config: UdfConfig,
    pub source_package: SourcePackage,
    pub analyze_results: BTreeMap<CanonicalizedModulePath, AnalyzedModule>,
}

#[derive(Debug)]
pub struct QueryReturn {
    pub result: Result<JsonPackedValue, JsError>,
    pub log_lines: LogLines,
    pub token: Token,
    pub journal: QueryJournal,
}

#[derive(Debug)]
pub struct RedactedQueryReturn {
    pub result: Result<JsonPackedValue, RedactedJsError>,
    pub log_lines: RedactedLogLines,
    pub token: Token,
    pub journal: SerializedQueryJournal,
}

#[derive(Debug)]
pub struct MutationReturn {
    pub value: JsonPackedValue,
    pub log_lines: LogLines,
    pub ts: Timestamp,
}

#[derive(Debug)]
pub struct RedactedMutationReturn {
    pub value: JsonPackedValue,
    pub log_lines: RedactedLogLines,
    pub ts: Timestamp,
}

#[derive(thiserror::Error, Debug)]
#[error("Mutation failed: {error}")]
pub struct MutationError {
    pub error: JsError,
    pub log_lines: LogLines,
}

#[derive(thiserror::Error, Debug)]
#[error("Mutation failed: {error}")]
pub struct RedactedMutationError {
    pub error: RedactedJsError,
    pub log_lines: RedactedLogLines,
}

#[derive(Debug)]
pub struct ActionReturn {
    pub value: JsonPackedValue,
    pub log_lines: LogLines,
}

#[derive(Debug)]
pub struct RedactedActionReturn {
    pub value: JsonPackedValue,
    pub log_lines: RedactedLogLines,
}

#[derive(thiserror::Error, Debug)]
#[error("Action failed: {error}")]
pub struct ActionError {
    pub error: JsError,
    pub log_lines: LogLines,
}

#[derive(thiserror::Error, Debug)]
#[error("Action failed: {error}")]
pub struct RedactedActionError {
    pub error: RedactedJsError,
    pub log_lines: RedactedLogLines,
}

#[derive(Debug)]
pub struct FunctionReturn {
    pub value: JsonPackedValue,
    pub log_lines: RedactedLogLines,
}

#[derive(thiserror::Error, Debug)]
#[error("Function failed: {error}")]
pub struct FunctionError {
    pub error: RedactedJsError,
    pub log_lines: RedactedLogLines,
}

// Ordered so that all unsets come before sets
#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub enum EnvVarChange {
    Unset(EnvVarName),
    Set {
        variable: EnvironmentVariable,
        /// `None` keeps the visibility of the variable being replaced. When
        /// that variable is new or its visibility is undecided,
        /// [`detect_visibility`] chooses.
        visibility: Option<EnvVarVisibility>,
    },
}

/// A variable as it is before or after an [`EnvVarChange`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EnvVarState {
    /// `None` while the visibility is undecided.
    pub visibility: Option<EnvVarVisibility>,
}

/// A variable's visibility and value at one point of an update.
#[derive(Clone)]
struct EnvVarSnapshot {
    visibility: Option<EnvVarVisibility>,
    value: EnvVarValue,
    /// Whether [`detect_visibility`] chose `visibility`.
    detected: bool,
}

/// What the [`EnvVarChange`]s for one variable did, for the client that
/// requested them.
#[derive(Debug, PartialEq, Eq)]
pub struct EnvVarChangeOutcome {
    pub name: EnvVarName,
    /// `None` when the variable didn't exist before the update.
    pub before: Option<EnvVarState>,
    /// `None` when the variable doesn't exist after the update.
    pub after: Option<EnvVarState>,
    /// Whether the stored value differs from before the update, so an unset
    /// followed by a set of the same value leaves it false. `None` when the
    /// update sets a variable that was a secret and was called with
    /// [`SecretValueComparison::Skip`].
    pub value_changed: Option<bool>,
    /// Whether [`detect_visibility`] chose the visibility the variable has
    /// after the update.
    pub detected: bool,
}

/// Whether [`Application::update_environment_variables`] compares a new value
/// with the value of a secret it replaces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SecretValueComparison {
    /// Report `value_changed` for secrets too, and leave a secret set to its
    /// current value untouched. Only for updates that are committed: a wrong
    /// guess of the secret's value then replaces it, so a caller can't repeat
    /// the comparison to test guesses, and a right one tells the caller
    /// nothing it didn't know.
    Compare,
    /// Don't compare a new value with a secret's, report `value_changed` as
    /// `None` for it, and replace it even when the value is the same. For dry
    /// runs, which a caller could repeat to test guesses, either from the
    /// result or from the update's timing.
    Skip,
}

#[derive(Debug)]
pub struct EnvVarUpdate {
    pub audit_events: Vec<DeploymentAuditLogEvent>,
    /// One outcome per variable the changes name, in the order of the
    /// first change to each.
    pub outcomes: Vec<EnvVarChangeOutcome>,
}

impl EnvVarChange {
    /// Sets a variable without choosing its visibility.
    pub fn set(variable: EnvironmentVariable) -> Self {
        Self::Set {
            variable,
            visibility: None,
        }
    }
}

pub(crate) fn validate_env_var_values(
    env_vars: &BTreeMap<EnvVarName, EnvVarValue>,
    declarations: &BTreeMap<Identifier, EnvVarValidator>,
) -> anyhow::Result<()> {
    for (name, value) in env_vars {
        let name_str = name.as_ref();
        if let Ok(identifier) = name_str.parse::<Identifier>()
            && let Some(env_var_validator) = declarations.get(&identifier)
        {
            env_var_validator
                .check_provided_value(value.as_ref())
                .map_err(|_| {
                    ErrorMetadata::bad_request(
                        "InvalidEnvironmentVariable",
                        format!(
                            "Environment variable {name_str} does not match its declared \
                             validator {}.",
                            env_var_validator.validator
                        ),
                    )
                })?;
        }
    }
    Ok(())
}

#[derive(Clone)]
pub struct ApplicationStorage {
    pub files_storage: Arc<dyn Storage>,
    pub modules_storage: Arc<dyn Storage>,
    search_storage: Arc<dyn Storage>,
    pub exports_storage: Arc<dyn Storage>,
    snapshot_imports_storage: Arc<dyn Storage>,
}

pub enum ExportRequest {
    SnapshotExport,
    CloudBackup,
    SystemCloudBackup { expiration_ts_ns: Option<u64> },
}

#[derive(Clone)]
pub struct Application<RT: Runtime> {
    runtime: RT,
    database: Database<RT>,
    runner: Arc<ApplicationFunctionRunner<RT>>,
    function_log: FunctionExecutionLog<RT>,
    file_storage: FileStorage<RT>,
    application_storage: ApplicationStorage,
    usage_counter: UsageCounter,
    usage_event_logger: Arc<dyn UsageEventLogger>,
    usage_meter: Arc<UsageMeter>,
    key_broker: KeyBroker,
    deployment: DeploymentMetadata,
    workers: WorkerHandles,
    log_visibility: Arc<dyn LogVisibility<RT>>,
    system_env_var_names: HashSet<EnvVarName>,
    app_auth: Arc<ApplicationAuth<RT>>,
    log_manager_client: LogManagerClient,
    audit_log_client: AuditLogClient,
    sentry_tags: Arc<RwLock<Vec<(&'static str, String)>>>,
    // Serializes `_backend_info` writes together with the log-streaming permission
    // and Sentry tag updates that follow them.
    backend_info_write_lock: Arc<tokio::sync::Mutex<()>>,
    oidc_http_client: CachedHttpClient,
}

/// Create storage based on the storage type configuration
pub async fn create_storage<RT: Runtime>(
    runtime: RT,
    storage_type: &model::database_globals::types::StorageType,
    use_case: StorageUseCase,
) -> anyhow::Result<Arc<dyn Storage>> {
    let storage: Arc<dyn Storage> = match storage_type {
        model::database_globals::types::StorageType::S3 { s3_prefix } => {
            Arc::new(S3Storage::for_use_case(use_case, s3_prefix.clone(), runtime).await?)
        },
        model::database_globals::types::StorageType::Local { dir } => {
            let storage = LocalDirStorage::for_use_case(runtime, dir, use_case)?;
            tracing::info!("{use_case} storage path: {:?}", storage.path());
            Arc::new(storage)
        },
    };
    Ok(storage)
}

const DEFAULT_AUDIT_LOG_LIMIT: usize = 15;
const MAX_AUDIT_LOG_LIMIT: usize = 100;

fn ensure_export_file_storage_within_limit(
    format: ExportFormat,
    latest_file_storage_size: Option<u64>,
) -> anyhow::Result<()> {
    if matches!(
        format,
        ExportFormat::Zip {
            include_storage: true
        }
    ) && let Some(file_storage_size) = latest_file_storage_size
    {
        ::exports::ensure_file_storage_export_size(file_storage_size)?;
    }
    Ok(())
}

impl<RT: Runtime> Application<RT> {
    pub async fn initialize_storage(
        runtime: RT,
        database: &Database<RT>,
        storage_tag_initializer: StorageTagInitializer,
        deployment_name: String,
    ) -> anyhow::Result<ApplicationStorage> {
        let storage_type = {
            let mut tx = database.begin_system().await?;
            let storage_type = DatabaseGlobalsModel::new(&mut tx)
                .initialize_storage_tag(storage_tag_initializer, deployment_name)
                .await?;
            database.commit(tx, "init_storage").await?;
            storage_type
        };

        let files_storage =
            create_storage(runtime.clone(), &storage_type, StorageUseCase::Files).await?;
        let modules_storage =
            create_storage(runtime.clone(), &storage_type, StorageUseCase::Modules).await?;
        let search_storage = create_storage(
            runtime.clone(),
            &storage_type,
            StorageUseCase::SearchIndexes,
        )
        .await?;
        let exports_storage =
            create_storage(runtime.clone(), &storage_type, StorageUseCase::Exports).await?;
        let snapshot_imports_storage = create_storage(
            runtime.clone(),
            &storage_type,
            StorageUseCase::SnapshotImports,
        )
        .await?;

        // Search storage needs to be set for Database to be fully initialized
        database.set_search_storage(search_storage.clone());
        tracing::info!("{:?} storage is configured.", storage_type);

        Ok(ApplicationStorage {
            files_storage,
            modules_storage,
            search_storage,
            exports_storage,
            snapshot_imports_storage,
        })
    }

    pub async fn new(
        runtime: RT,
        database: Database<RT>,
        file_storage: FileStorage<RT>,
        application_storage: ApplicationStorage,
        usage_event_logger: Arc<dyn UsageEventLogger>,
        usage_limit_notifier: Arc<dyn UsageLimitNotifier>,
        key_broker: KeyBroker,
        deployment: DeploymentMetadata,
        function_runner: Arc<dyn FunctionRunner<RT>>,
        convex_origin: ConvexOrigin,
        convex_site: ConvexSite,
        searcher: Arc<dyn Searcher>,
        segment_term_metadata_fetcher: Arc<dyn SegmentTermMetadataFetcher>,
        persistence: Arc<dyn Persistence>,
        node_actions: NodeActions<RT>,
        log_visibility: Arc<dyn LogVisibility<RT>>,
        app_auth: Arc<ApplicationAuth<RT>>,
        cache: QueryCache,
        fetch_client: Arc<dyn FetchClient>,
        sentry_transport: Arc<dyn sentry::TransportFactory>,
        lease_lost_shutdown: ShutdownSignal,
        export_provider: Arc<dyn ExportProvider<RT>>,
        deleted_tablet_receiver: tokio::sync::mpsc::Receiver<TabletId>,
        oidc_http_client: CachedHttpClient,
        ai_gateway_jwt_minter: Option<Arc<dyn ai_gateway_jwt::AiGatewayJwtMinter>>,
        integration_runtime_jwt_minter: Option<
            Arc<dyn integration_runtime_jwt::IntegrationRuntimeJwtMinter>,
        >,
        source_map_cache: SourceMapCache<RT>,
    ) -> anyhow::Result<Self> {
        // Wrap the usage logger so usage is recorded for enforcement before
        // being forwarded downstream.
        let usage_meter = Arc::new(UsageMeter::new(runtime.system_time())?);
        let usage_event_logger: Arc<dyn UsageEventLogger> =
            UsageLimitRecorder::new(runtime.clone(), usage_meter.clone(), usage_event_logger);

        let deployment_name = deployment.name.clone();
        let deployment_region = deployment.region.clone();
        let default_system_env_vars = btreemap! {
            CONVEX_ORIGIN.clone() => convex_origin.parse()?,
            CONVEX_SITE.clone() => convex_site.parse()?
        };

        let mut index_worker = Arc::new(Mutex::new(None));
        if *ENABLE_INDEX_BACKFILL {
            let index_worker_fut = IndexWorker::new(
                runtime.clone(),
                persistence.clone(),
                database.retention_validator(),
                database.clone(),
                deployment_name.clone(),
                UsageCounter::new(usage_event_logger.clone()),
            );
            index_worker = Arc::new(Mutex::new(Some(
                runtime.spawn("index_worker", index_worker_fut),
            )));
        };
        let fast_forward_worker =
            FastForwardIndexWorker::create_and_start(runtime.clone(), database.clone());
        let fast_forward_worker = Arc::new(Mutex::new(
            runtime.spawn("fast_forward_worker", fast_forward_worker),
        ));
        let search_worker = SearchIndexWorkers::create_and_start(
            runtime.clone(),
            database.clone(),
            persistence.reader(),
            application_storage.search_storage.clone(),
            searcher,
            segment_term_metadata_fetcher,
        );
        let search_worker = Arc::new(Mutex::new(search_worker));
        let search_and_vector_bootstrap_worker =
            Arc::new(Mutex::new(database.start_search_and_vector_bootstrap()));
        let table_summary_worker = TableSummaryWorker::start(
            runtime.clone(),
            database.clone(),
            persistence.clone(),
            lease_lost_shutdown,
        );
        let schema_worker = Arc::new(Mutex::new(runtime.spawn(
            "schema_worker",
            SchemaWorker::start(runtime.clone(), database.clone()),
        )));

        let system_table_cleanup_worker = SystemTableCleanupWorker::new(
            runtime.clone(),
            database.clone(),
            application_storage.exports_storage.clone(),
            deleted_tablet_receiver,
        );
        let system_table_cleanup_worker = Arc::new(Mutex::new(
            runtime.spawn("system_table_cleanup_worker", system_table_cleanup_worker),
        ));

        let mut tx = database.begin(Identity::system()).await?;
        let mut bi = BackendInfoModel::new(&mut tx);
        let log_streaming_allowed = bi.is_log_streaming_allowed().await?;

        let usage_counter = UsageCounter::new(usage_event_logger.clone());
        let log_manager_client = LogManager::start(
            runtime.clone(),
            database.clone(),
            fetch_client.clone(),
            sentry_transport,
            deployment_name.clone(),
            deployment_region.as_ref().map(|r| r.to_string()),
            log_streaming_allowed,
            usage_counter.clone(),
        )
        .await;

        let audit_log_config = AuditLogConfigModel::new(&mut tx).get_or_create().await?;
        let audit_log_client = AuditLogClient::new(
            log_manager_client.clone(),
            audit_log_config.firehose_stream_name.clone(),
            &deployment.name,
        )
        .await?;

        let usage_limit_configs = UsageLimitsModel::new(&mut tx)
            .list()
            .await?
            .into_iter()
            .map(|config| {
                let id = config.id();
                (id, config.into_value())
            })
            .collect();
        usage_meter.refresh_configs(usage_limit_configs);
        let usage_limit_worker = Arc::new(Mutex::new(Some(runtime.spawn(
            "usage_limit_worker",
            UsageLimitWorker::start(
                runtime.clone(),
                database.clone(),
                Arc::new(log_manager_client.clone()),
                usage_limit_notifier.clone(),
                usage_meter.clone(),
            ),
        ))));

        let function_log = FunctionExecutionLog::new(
            runtime.clone(),
            usage_counter.clone(),
            Arc::new(log_manager_client.clone()),
        );

        {
            let function_log = function_log.clone();
            database.set_invalidation_callback(Arc::new(move |events| {
                function_log.record_subscription_invalidations(events);
            }))?;
        }

        let runner = Arc::new(ApplicationFunctionRunner::new(
            runtime.clone(),
            database.clone(),
            key_broker.clone(),
            function_runner.clone(),
            node_actions,
            file_storage.transactional_file_storage.clone(),
            application_storage.modules_storage.clone(),
            source_map_cache,
            function_log.clone(),
            audit_log_client.clone(),
            default_system_env_vars.clone(),
            cache,
            ai_gateway_jwt_minter,
            integration_runtime_jwt_minter,
            deployment.clone(),
            export_provider.clone(),
        ));
        function_runner.set_action_callbacks(runner.clone());

        let scheduled_job_runner = ScheduledJobRunner::start(
            runtime.clone(),
            deployment_name.clone(),
            database.clone(),
            runner.clone(),
            function_log.clone(),
        );

        let cron_job_executor_fut = CronJobExecutor::run(
            runtime.clone(),
            deployment_name.clone(),
            database.clone(),
            runner.clone(),
            function_log.clone(),
        );
        let cron_job_executor = Arc::new(Mutex::new(
            runtime.spawn("cron_job_executor", cron_job_executor_fut),
        ));

        let s3_export_worker = S3ExportWorker::new(
            runtime.clone(),
            database.clone(),
            deployment_name.clone(),
            export_provider.clone(),
            usage_counter.clone(),
            key_broker.clone(),
            Arc::new(log_manager_client.clone()),
        );
        let s3_export_worker = Arc::new(Mutex::new(Some(
            runtime.spawn("s3_export_worker", s3_export_worker.run()),
        )));

        let usage_gauges_tracking_worker = UsageGaugesTrackingWorker::start(
            runtime.clone(),
            database.clone(),
            usage_event_logger.clone(),
            Arc::new(log_manager_client.clone()),
            deployment_name.clone(),
        )?;

        let export_worker = ExportWorker::new(
            runtime.clone(),
            database.clone(),
            application_storage.exports_storage.clone(),
            application_storage.files_storage.clone(),
            export_provider.clone(),
            usage_counter.clone(),
            deployment_name.clone(),
            usage_gauges_tracking_worker.clone(),
        );
        let export_worker = Arc::new(Mutex::new(Some(
            runtime.spawn("export_worker", export_worker),
        )));

        let backup_schedule_worker = Arc::new(Mutex::new(runtime.spawn(
            "backup_schedule_worker",
            backup_schedule_worker::run(
                runtime.clone(),
                database.clone(),
                log_manager_client.clone(),
            ),
        )));

        let snapshot_import_worker = SnapshotImportWorker::start(
            runtime.clone(),
            database.clone(),
            application_storage.snapshot_imports_storage.clone(),
            file_storage.clone(),
            usage_counter.clone(),
        );
        let snapshot_import_worker = Arc::new(Mutex::new(Some(
            runtime.spawn("snapshot_import_worker", snapshot_import_worker),
        )));

        let migration_worker = MigrationWorker::new(
            runtime.clone(),
            persistence.clone(),
            database.clone(),
            application_storage.modules_storage.clone(),
        );
        let migration_worker = Arc::new(Mutex::new(Some(
            runtime.spawn("migration_worker", Box::pin(migration_worker.go())),
        )));

        let workers = WorkerHandles {
            usage_gauges_tracking_worker,
            scheduled_job_runner,
            cron_job_executor,
            index_worker,
            fast_forward_worker,
            search_worker,
            search_and_vector_bootstrap_worker,
            table_summary_worker,
            schema_worker,
            snapshot_import_worker,
            export_worker,
            backup_schedule_worker,
            s3_export_worker,
            system_table_cleanup_worker,
            migration_worker,
            usage_limit_worker,
            usage_limit_notifier,
        };

        Ok(Self {
            runtime,
            database,
            runner,
            function_log,
            file_storage,
            application_storage,
            usage_event_logger,
            usage_counter,
            usage_meter,
            key_broker,
            deployment,
            workers,
            log_visibility,
            system_env_var_names: default_system_env_vars.into_keys().collect(),
            app_auth,
            log_manager_client,
            audit_log_client,
            sentry_tags: Default::default(),
            backend_info_write_lock: Default::default(),
            oidc_http_client,
        })
    }

    pub fn usage_meter(&self) -> &Arc<UsageMeter> {
        &self.usage_meter
    }

    pub fn runtime(&self) -> RT {
        self.runtime.clone()
    }

    pub fn modules_storage(&self) -> &Arc<dyn Storage> {
        &self.application_storage.modules_storage
    }

    pub fn key_broker(&self) -> &KeyBroker {
        &self.key_broker
    }

    pub fn runner(&self) -> Arc<ApplicationFunctionRunner<RT>> {
        self.runner.clone()
    }

    pub async fn mint_ai_gateway_jwt(
        &self,
        identity: &Identity,
        claims: AttributionClaims,
        request_id: &RequestId,
    ) -> anyhow::Result<String> {
        self.runner
            .mint_ai_gateway_jwt(identity, claims, request_id)
            .await
    }

    pub async fn sign_deployment_jwt(
        &self,
        identity: Identity,
        component: ComponentId,
        args: serde_json::Value,
    ) -> anyhow::Result<String> {
        self.runner
            .sign_deployment_jwt(identity, component, args)
            .await
    }

    pub async fn mint_integration_runtime_jwt(
        &self,
        identity: &Identity,
        integration: &str,
    ) -> anyhow::Result<String> {
        self.runner
            .mint_integration_runtime_jwt(identity, integration)
            .await
    }

    /// Served at `/.well-known/jwks.json`.
    pub async fn deployment_jwks(&self) -> anyhow::Result<serde_json::Value> {
        Ok(serde_json::to_value(
            self.key_broker.deployment_jwt_keys().jwks()?,
        )?)
    }

    pub fn metrics_log(&self, identity: &Identity) -> anyhow::Result<FunctionMetricsLog<'_, RT>> {
        identity.require_operation(DeploymentOp::ViewMetrics)?;
        Ok(FunctionMetricsLog::new(&self.function_log))
    }

    pub fn function_log(&self, identity: &Identity) -> anyhow::Result<FunctionEntriesLog<'_, RT>> {
        identity.require_operation(DeploymentOp::ViewLogs)?;
        Ok(FunctionEntriesLog::new(&self.function_log))
    }

    pub async fn list_audit_log_events(
        &self,
        identity: Identity,
        from_ts_ms: u64,
        limit: Option<usize>,
        cursor: Option<String>,
    ) -> anyhow::Result<(Vec<DeploymentAuditLogEntry>, Option<String>)> {
        identity.require_operation(DeploymentOp::ViewAuditLog)?;

        let limit = limit.unwrap_or(DEFAULT_AUDIT_LOG_LIMIT);
        if limit == 0 || limit > MAX_AUDIT_LOG_LIMIT {
            anyhow::bail!(ErrorMetadata::bad_request(
                "LimitOutOfRange",
                format!("The limit for audit logs must be between 1 and {MAX_AUDIT_LOG_LIMIT}"),
            ));
        }
        let cursor = cursor
            .map(|cursor| self.key_broker().decrypt_cursor(cursor))
            .transpose()?;

        let mut tx = self.begin(identity).await?;
        let retention_days = BackendInfoModel::new(&mut tx)
            .get()
            .await?
            .map(|backend_info| backend_info.audit_log_retention_days);
        match retention_days {
            None => anyhow::bail!(ErrorMetadata::forbidden(
                "AuditLogsDisabled",
                "Audit logs are not available on your current plan. See \
                 https://www.convex.dev/pricing to upgrade.",
            )),
            Some(-1) => (),
            Some(retention_days) => {
                let now_ms = tx.runtime().unix_timestamp().as_ms_since_epoch()?;
                let retention_ms = retention_days as u64 * 24 * 60 * 60 * 1000;
                if from_ts_ms < now_ms.saturating_sub(retention_ms) {
                    anyhow::bail!(ErrorMetadata::forbidden(
                        "AuditLogsTooOld",
                        format!(
                            "Audit logs are only available for the last {retention_days} days."
                        ),
                    ));
                }
            },
        }

        let (events, next_cursor) = DeploymentAuditLogModel::new(&mut tx)
            .list_events_from_time(from_ts_ms, None, cursor, limit)
            .await?;
        let cursor = next_cursor.map(|cursor| self.key_broker().encrypt_cursor(&cursor));
        Ok((events, cursor))
    }

    pub fn log_manager_client(&self) -> &LogManagerClient {
        &self.log_manager_client
    }

    pub fn audit_log_client(&self) -> &AuditLogClient {
        &self.audit_log_client
    }

    pub fn now_ts_for_reads(&self) -> RepeatableTimestamp {
        self.database.now_ts_for_reads()
    }

    pub fn deployment_name(&self) -> String {
        self.deployment.name.clone()
    }

    pub fn deployment(&self) -> &DeploymentMetadata {
        &self.deployment
    }

    #[fastrace::trace]
    pub async fn begin(&self, identity: Identity) -> anyhow::Result<Transaction<RT>> {
        self.database.begin(identity).await
    }

    #[fastrace::trace]
    pub async fn commit(
        &self,
        transaction: Transaction<RT>,
        write_source: impl Into<WriteSource>,
    ) -> anyhow::Result<Timestamp> {
        self.database.commit(transaction, write_source).await
    }

    #[fastrace::trace]
    pub async fn subscribe_and_wait_for_invalidation(
        &self,
        token: Token,
    ) -> anyhow::Result<Option<Timestamp>> {
        self.database
            .subscribe_and_wait_for_invalidation(token)
            .await
    }

    pub fn usage_counter(&self) -> UsageCounter {
        self.usage_counter.clone()
    }

    pub fn snapshot(&self, ts: RepeatableTimestamp) -> anyhow::Result<Snapshot> {
        self.database.snapshot(ts)
    }

    pub async fn index_page(
        &self,
        ts: RepeatableTimestamp,
        index: IndexRef,
        tablet_id: TabletId,
        interval: &Interval,
        order: Order,
        max_size: usize,
    ) -> anyhow::Result<(
        Vec<(IndexKeyBytes, Timestamp, PackedDocument)>,
        CursorPosition,
    )> {
        self.database
            .index_page(ts, index, tablet_id, interval, order, max_size)
            .await
    }

    pub fn latest_snapshot(&self) -> anyhow::Result<Snapshot> {
        self.database.latest_snapshot()
    }

    pub async fn wait_for_table_summary_bootstrap(&self) -> anyhow::Result<()> {
        self.workers.table_summary_worker.wait_for_bootstrap().await
    }

    /// The latest table shapes published by the `TableSummaryWorker`, or
    /// `None` if the worker has not published yet. These may lag the latest
    /// snapshot -- see [`TableShapes`].
    pub fn table_shapes(&self) -> Option<Arc<TableShapes>> {
        self.database.table_shapes()
    }

    /// Table shapes exact at `ts`, catching up the published shapes by
    /// replaying the documents log if they are stale. `None` if the
    /// `TableSummaryWorker` has not published yet.
    pub async fn table_shapes_at(
        &self,
        ts: RepeatableTimestamp,
    ) -> anyhow::Result<Option<Arc<TableShapes>>> {
        self.database.table_shapes_at(ts).await
    }

    pub fn app_auth(&self) -> &Arc<ApplicationAuth<RT>> {
        &self.app_auth
    }

    pub async fn text_search_at_ts(
        &self,
        index_id: IndexId,
        printable_index_name: IndexName,
        query: pb::searchlight::TextQuery,
        pending_updates: Vec<DocumentUpdate>,
        ts: RepeatableTimestamp,
    ) -> anyhow::Result<TextSearchResults> {
        self.database
            .text_search_at_ts(index_id, printable_index_name, query, pending_updates, ts)
            .await
    }

    pub async fn vector_search(
        &self,
        identity: Identity,
        query: VectorSearch,
    ) -> anyhow::Result<(Vec<PublicVectorSearchQueryResult>, FunctionUsageStats)> {
        self.database.vector_search(identity, query).await
    }

    pub async fn storage_generate_upload_url(
        &self,
        identity: Identity,
        component: ComponentId,
    ) -> anyhow::Result<String> {
        let issued_ts = self.runtime().unix_timestamp();
        let mut tx = self.begin(identity).await?;
        let url = self
            .file_storage
            .transactional_file_storage
            .generate_upload_url(
                &mut tx,
                &self.key_broker().function_runner_keybroker(),
                issued_ts,
                component,
            )
            .await?;

        Ok(url)
    }

    pub async fn read_only_udf(
        &self,
        request_context: RequestContext,
        path: PublicFunctionPath,
        args: SerializedArgs,
        identity: Identity,
        caller: FunctionCaller,
        invocation: QueryInvocation,
    ) -> anyhow::Result<RedactedQueryReturn> {
        let ts = *self.now_ts_for_reads();
        self.read_only_udf_at_ts(
            request_context,
            path,
            args,
            identity,
            ts,
            None,
            caller,
            invocation,
        )
        .await
    }

    #[fastrace::trace]
    pub async fn read_only_udf_at_ts(
        &self,
        request_context: RequestContext,
        path: PublicFunctionPath,
        args: SerializedArgs,
        identity: Identity,
        ts: Timestamp,
        journal: Option<Option<String>>,
        caller: FunctionCaller,
        invocation: QueryInvocation,
    ) -> anyhow::Result<RedactedQueryReturn> {
        let request_id = request_context.request_id.clone();
        let persistence_version = self.database.persistence_version();
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;

        let query_return: anyhow::Result<_> = try_anyhow!({
            let journal = journal
                .map(|serialized_journal| {
                    self.key_broker
                        .decrypt_query_journal(serialized_journal, persistence_version)
                })
                .transpose()?;
            self.runner
                .run_query_at_ts(
                    request_context.clone(),
                    path,
                    args,
                    identity,
                    ts,
                    journal,
                    caller,
                    invocation,
                )
                .await?
        });

        let redacted_query_return = match query_return {
            Ok(query_return) => RedactedQueryReturn {
                result: match query_return.result {
                    Ok(r) => Ok(r),
                    Err(e) => Err(RedactedJsError::from_js_error(e, block_logging, request_id)),
                },
                log_lines: RedactedLogLines::from_log_lines(query_return.log_lines, block_logging),
                token: query_return.token,
                journal: self
                    .key_broker
                    .encrypt_query_journal(&query_return.journal, persistence_version),
            },
            Err(e) if e.is_deterministic_user_error() => RedactedQueryReturn {
                result: Err(RedactedJsError::from_js_error(
                    JsError::from_error(e),
                    block_logging,
                    request_id,
                )),
                log_lines: RedactedLogLines::empty(),
                // Create a token for an empty read set because we haven't
                // done any reads yet.
                token: Token::empty(ts),
                journal: self
                    .key_broker
                    .encrypt_query_journal(&QueryJournal::new(), persistence_version),
            },
            Err(e) => anyhow::bail!(e),
        };
        Ok(redacted_query_return)
    }

    #[fastrace::trace]
    pub async fn mutation_udf(
        &self,
        request_context: RequestContext,
        path: PublicFunctionPath,
        args: SerializedArgs,
        identity: Identity,
        // Identifier used to make this mutation idempotent.
        mutation_identifier: Option<SessionRequestIdentifier>,
        caller: FunctionCaller,
        mutation_queue_length: Option<usize>,
    ) -> anyhow::Result<Result<RedactedMutationReturn, RedactedMutationError>> {
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;
        let request_id = request_context.request_id.clone();
        let result = match self
            .runner
            .retry_mutation(
                request_context,
                path,
                args,
                identity,
                mutation_identifier,
                caller,
                mutation_queue_length,
            )
            .await
        {
            Ok(Ok(mutation_return)) => Ok(RedactedMutationReturn {
                value: mutation_return.value,
                log_lines: RedactedLogLines::from_log_lines(
                    mutation_return.log_lines,
                    block_logging,
                ),
                ts: mutation_return.ts,
            }),
            Ok(Err(mutation_error)) => Err(RedactedMutationError {
                error: RedactedJsError::from_js_error(
                    mutation_error.error,
                    block_logging,
                    request_id,
                ),
                log_lines: RedactedLogLines::from_log_lines(
                    mutation_error.log_lines,
                    block_logging,
                ),
            }),
            Err(e) if e.is_deterministic_user_error() => Err(RedactedMutationError {
                error: RedactedJsError::from_js_error(
                    JsError::from_error(e),
                    block_logging,
                    request_id,
                ),
                log_lines: RedactedLogLines::empty(),
            }),
            Err(e) => anyhow::bail!(e),
        };
        Ok(result)
    }

    #[fastrace::trace]
    pub async fn action_udf(
        &self,
        request_context: RequestContext,
        name: PublicFunctionPath,
        args: SerializedArgs,
        identity: Identity,
        caller: FunctionCaller,
    ) -> anyhow::Result<Result<RedactedActionReturn, RedactedActionError>> {
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;

        let should_spawn = caller.run_until_completion_if_cancelled();
        let runner: Arc<ApplicationFunctionRunner<RT>> = self.runner.clone();
        let request_id = request_context.request_id.clone();
        let span = SpanContext::current_local_parent()
            .map(|ctx| Span::root(format!("{}::actions_future", func_path!()), ctx))
            .unwrap_or(Span::noop());
        let run_action = async move {
            runner
                .run_action(request_context, name, args, identity, caller)
                .in_span(span)
                .await
        };
        let result = if should_spawn {
            // Spawn running the action in a separate future. This way, even if we
            // get cancelled, it will continue to run to completion.
            let (tx, rx) = oneshot::channel();
            // TODO: cancel this handle with the application
            self.runtime.spawn_background("run_action", async move {
                let result = run_action.await;
                // Don't log errors if the caller has gone away.
                _ = tx.send(result);
            });
            rx.await
                .context("run_action one shot sender dropped prematurely?")?
        } else {
            // Await the action future. This means if we get cancelled the action
            // future will get dropped.
            run_action.await
        };
        let result = match result {
            Ok(Ok(action_return)) => Ok(RedactedActionReturn {
                value: action_return.value,
                log_lines: RedactedLogLines::from_log_lines(action_return.log_lines, block_logging),
            }),
            Ok(Err(action_error)) => Err(RedactedActionError {
                error: RedactedJsError::from_js_error(
                    action_error.error,
                    block_logging,
                    request_id,
                ),
                log_lines: RedactedLogLines::from_log_lines(action_error.log_lines, block_logging),
            }),
            Err(e) => anyhow::bail!(e),
        };
        Ok(result)
    }

    #[fastrace::trace]
    pub async fn http_action_udf(
        &self,
        request_context: RequestContext,
        http_request: HttpActionRequest,
        identity: Identity,
        caller: FunctionCaller,
        mut response_streamer: HttpActionResponseStreamer,
    ) -> anyhow::Result<()> {
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;
        let rt_ = self.runtime.clone();

        // Spawn running the action in a separate future. This way, even if we
        // get cancelled, it will continue to run to completion.
        let (tx, rx) = oneshot::channel();
        let runner = self.runner.clone();
        let span = SpanContext::current_local_parent()
            .map(|ctx| Span::root(format!("{}::http_actions_future", func_path!()), ctx))
            .unwrap_or(Span::noop());
        let response_streamer_ = response_streamer.clone();
        // TODO: cancel this handle with the application
        self.runtime
            .spawn_background("run_http_action", async move {
                let result = runner
                    .run_http_action(
                        request_context,
                        http_request,
                        response_streamer_,
                        identity,
                        caller,
                    )
                    .in_span(span)
                    .await;
                if let Err(Err(mut e)) = tx.send(result) {
                    // If the caller has gone away, and the result is a system error,
                    // log to sentry.
                    report_error(&mut e).await;
                }
                rt_.pause_client().wait("end_run_http_action").await;
            });
        let result = rx
            .await
            .context("run_http_action one shot sender dropped prematurely?")?;
        match result {
            Ok(HttpActionResult::Error(error)) => {
                let response_parts =
                    RedactedJsError::from_js_error(error, block_logging, RequestId::new())
                        .to_http_response_parts();
                for part in response_parts {
                    response_streamer.send_part(part)??;
                }
            },
            Ok(HttpActionResult::Streamed) => (),
            Err(e) => anyhow::bail!(e),
        };
        Ok(())
    }

    /// Run a function of an arbitrary type from its name
    pub async fn any_udf(
        &self,
        request_context: RequestContext,
        path: CanonicalizedComponentFunctionPath,
        args: SerializedArgs,
        identity: Identity,
        caller: FunctionCaller,
    ) -> anyhow::Result<Result<FunctionReturn, FunctionError>> {
        let request_id = request_context.request_id.clone();
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;

        // We use a separate transaction to get the type of the UDF before calling the
        // appropriate type-specific code. While this could lead to incorrect
        // "function not found" messages errors if the user changes the type of the
        // UDF between the two transactions without deleting it, this situation is
        // rare enough to disregard it.
        let mut tx_type = self.begin(identity.clone()).await?;

        let canonicalized_path = path.clone();
        let Some(analyzed_function) = ModuleModel::new(&mut tx_type)
            .get_analyzed_function(&canonicalized_path)
            .await?
            .ok()
            .filter(|af| {
                (identity.is_admin() || af.visibility == Some(Visibility::Public))
                    && af.udf_type != UdfType::HttpAction
            })
        else {
            let missing_or_internal = format!(
                "Could not find function for '{}'{}. Did you forget to run `npx convex dev`?",
                String::from(canonicalized_path.udf_path.strip()),
                canonicalized_path.component.in_component_str(),
            );
            return Ok(Err(FunctionError {
                error: RedactedJsError::from_js_error(
                    JsError::from_message(missing_or_internal),
                    block_logging,
                    request_id,
                ),
                log_lines: RedactedLogLines::empty(),
            }));
        };

        match analyzed_function.udf_type {
            UdfType::Query => self
                .read_only_udf(
                    request_context,
                    PublicFunctionPath::Component(path),
                    args,
                    identity,
                    caller,
                    QueryInvocation::Fresh,
                )
                .await
                .map(
                    |RedactedQueryReturn {
                         result, log_lines, ..
                     }| {
                        match result {
                            Ok(value) => Ok(FunctionReturn { value, log_lines }),
                            Err(error) => Err(FunctionError { error, log_lines }),
                        }
                    },
                ),
            UdfType::Mutation => self
                .mutation_udf(
                    request_context,
                    PublicFunctionPath::Component(path),
                    args,
                    identity,
                    None,
                    caller,
                    None,
                )
                .await
                .map(|res| {
                    res.map(
                        |RedactedMutationReturn {
                             value, log_lines, ..
                         }| FunctionReturn { value, log_lines },
                    )
                    .map_err(
                        |RedactedMutationError {
                             error, log_lines, ..
                         }| FunctionError { error, log_lines },
                    )
                }),
            UdfType::Action => self
                .action_udf(
                    request_context,
                    PublicFunctionPath::Component(path),
                    args,
                    identity,
                    caller,
                )
                .await
                .map(|res| {
                    res.map(
                        |RedactedActionReturn {
                             value, log_lines, ..
                         }| FunctionReturn { value, log_lines },
                    )
                    .map_err(
                        |RedactedActionError {
                             error, log_lines, ..
                         }| FunctionError { error, log_lines },
                    )
                }),
            UdfType::HttpAction => {
                anyhow::bail!(
                    "HTTP actions not supported in the /functions endpoint. A \"not found\" \
                     message should be returned instead."
                )
            },
            UdfType::Init => anyhow::bail!("Unexpected init function"),
        }
    }

    pub async fn request_export(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        format: ExportFormat,
        request: ExportRequest,
    ) -> anyhow::Result<DeveloperDocumentId> {
        Ok(self
            .request_export_document(identity, request_metadata, format, request)
            .await?
            .developer_id())
    }

    pub async fn request_export_document(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        format: ExportFormat,
        request: ExportRequest,
    ) -> anyhow::Result<ParsedDocument<Export>> {
        identity.require_operation(DeploymentOp::CreateBackups)?;
        ensure_export_file_storage_within_limit(
            format,
            self.workers
                .usage_gauges_tracking_worker
                .latest_file_storage_size(),
        )?;
        if let ExportRequest::SystemCloudBackup {
            expiration_ts_ns: Some(expiration_ts_ns),
        } = request
        {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .context("Time went backward")?;
            anyhow::ensure!(
                expiration_ts_ns >= now.as_nanos() as u64,
                ErrorMetadata::bad_request(
                    "SnapshotExpirationInPast",
                    "Snapshot expiration in past."
                )
            );
            let how_far = Duration::from_nanos(expiration_ts_ns) - now;
            anyhow::ensure!(
                how_far <= Duration::from_days(60),
                ErrorMetadata::bad_request(
                    "SnapshotExpirationTooLarge",
                    format!(
                        "Snapshot expiration is {} days in the future. Must be <= 60",
                        how_far.as_secs() / (60 * 60 * 24)
                    ),
                )
            );
        }

        let mut tx = self.begin(identity).await?;
        let mut exports_model = ExportsModel::new(&mut tx);
        let export_requested = exports_model.latest_requested().await?;
        let export_in_progress = exports_model.latest_in_progress().await?;
        let (requestor, expiration_ts_ns) = match request {
            ExportRequest::SnapshotExport => (ExportRequestor::SnapshotExport, None),
            ExportRequest::SystemCloudBackup { expiration_ts_ns } => {
                (ExportRequestor::CloudBackup, expiration_ts_ns)
            },
            ExportRequest::CloudBackup => {
                let completed = exports_model.list_unexpired_cloud_backups().await?.len();
                let active = export_requested
                    .iter()
                    .chain(&export_in_progress)
                    .filter(|export| export.requestor() == ExportRequestor::CloudBackup)
                    .count();
                let max_backups = BackendInfoModel::new(&mut tx).max_cloud_backups().await?;
                anyhow::ensure!(
                    ((completed + active) as u64) < max_backups,
                    ErrorMetadata::bad_request(
                        "MaxCloudBackupsReached",
                        format!(
                            "You have reached the maximum number of backups ({max_backups}) \
                             allowed for your deployment, please delete some old backups first."
                        ),
                    ),
                );
                let expiration_ts_ns = self.runtime.unix_timestamp().as_nanos()
                    + CLOUD_BACKUP_DEFAULT_EXPIRATION.as_nanos();
                let expiration_ts_ns = i64::try_from(expiration_ts_ns)
                    .context("Cloud backup expiration exceeds the timestamp range")?;
                (ExportRequestor::CloudBackup, Some(expiration_ts_ns as u64))
            },
        };

        let snapshot_id = match (export_requested, export_in_progress) {
            (None, None) => {
                ExportsModel::new(&mut tx)
                    .insert_requested(format, requestor, expiration_ts_ns)
                    .await
            },
            _ => Err(
                anyhow::anyhow!("Can only have one export requested or in progress at once")
                    .context(ErrorMetadata::bad_request(
                        "ExportInProgress",
                        "There is already an export requested or in progress.",
                    )),
            ),
        }?;
        let export = tx
            .get(snapshot_id)
            .await?
            .context("Newly requested export is missing")?
            .parse()?;
        self.commit_with_audit_log_events(
            tx,
            vec![DeploymentAuditLogEvent::RequestExport {
                id: DeveloperDocumentId::from(snapshot_id).encode(),
                component_id: None,
                component: ComponentPath::root(),
                format: format.audit_log_format().to_string(),
                requestor: requestor.usage_tag().to_string(),
            }],
            request_metadata,
            "request_export",
        )
        .await?;
        Ok(export)
    }

    pub async fn export_download_identity(
        &self,
        actor: ExportDownloadActor,
        download_token: String,
    ) -> anyhow::Result<Identity> {
        let principal = match (actor.member_id, actor.token_id) {
            (Some(member_id), _) => AdminIdentityPrincipal::Member(member_id),
            (None, None) => return Ok(Identity::system()),
            (None, Some(_)) => {
                let mut tx = self.begin(Identity::system()).await?;
                let backend_info = BackendInfoModel::new(&mut tx).get().await?.context(
                    ErrorMetadata::forbidden(
                        "InvalidExportDownloadToken",
                        "Invalid export download token",
                    ),
                )?;
                AdminIdentityPrincipal::Team(backend_info.team)
            },
        };
        Ok(Identity::DeploymentAdmin(
            AdminIdentity::new_for_access_token(
                self.deployment_name(),
                principal,
                download_token,
                true,
                AllowedOps::Only(vec![DeploymentOp::DownloadBackups]),
                self.runtime.system_time(),
                actor.token_id,
                None,
            ),
        ))
    }

    pub async fn get_zip_export(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        id: Either<DeveloperDocumentId, Timestamp>,
    ) -> anyhow::Result<(StorageGetStream, String)> {
        let mut tx = self.begin(identity).await?;
        let mut exports = ExportsModel::new(&mut tx);
        let export = match id {
            Either::Left(id) => exports.get(id).await?,
            Either::Right(ts) => exports.completed_export_at_ts(ts).await?,
        }
        .context(ErrorMetadata::not_found(
            "ExportNotFound",
            format!("The requested export {id} was not found"),
        ))?;
        self.download_export(tx, request_metadata, id, export).await
    }

    pub async fn get_zip_backup(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        id: DeveloperDocumentId,
    ) -> anyhow::Result<(StorageGetStream, String)> {
        let mut tx = self.begin(identity).await?;
        let backup = ExportsModel::new(&mut tx).require_cloud_backup(id).await?;
        self.download_export(tx, request_metadata, Either::Left(id), backup)
            .await
    }

    async fn download_export(
        &self,
        mut tx: Transaction<RT>,
        request_metadata: RequestMetadata,
        id: Either<DeveloperDocumentId, Timestamp>,
        export: ParsedDocument<Export>,
    ) -> anyhow::Result<(StorageGetStream, String)> {
        let snapshot_id = DeveloperDocumentId::from(export.id()).encode();
        let component = export.component();
        let format = export.format();
        let requestor = export.requestor();
        let (object_key, snapshot_ts) = match export.into_value() {
            Export::Completed {
                zip_object_key,
                start_ts,
                expiration_ts,
                ..
            } => {
                anyhow::ensure!(
                    !ExportsModel::new(&mut tx).is_expired(expiration_ts),
                    ErrorMetadata::bad_request(
                        "ExportExpired",
                        "This export has expired and can no longer be downloaded.",
                    )
                );
                (zip_object_key, start_ts)
            },
            Export::Failed { .. }
            | Export::Canceled { .. }
            | Export::InProgress { .. }
            | Export::Requested { .. } => {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "ExportNotComplete",
                    format!("The requested export {id} has not completed"),
                ))
            },
        };
        let storage_get_stream = self
            .application_storage
            .exports_storage
            .get(&object_key)
            .await?
            .context(ErrorMetadata::not_found(
                "ExportNotFound",
                format!("The requested export {snapshot_ts}/{object_key:?} was not found"),
            ))?;

        let component_id = component.serialize_to_string();
        let component_path = tx.must_component_path(component)?;
        self.commit_with_audit_log_events(
            tx,
            vec![DeploymentAuditLogEvent::DownloadExport {
                id: snapshot_id,
                component_id,
                component: component_path,
                format: format.audit_log_format().to_string(),
                requestor: requestor.usage_tag().to_string(),
            }],
            request_metadata,
            "download_export",
        )
        .await?;

        let filename = format!(
            // This should match the format in SnapshotExport.tsx.
            "snapshot_{}_{snapshot_ts}.zip",
            self.deployment.name
        );
        Ok((storage_get_stream, filename))
    }

    /// Returns the cloud export key - fully qualified to the instance.
    pub fn cloud_export_key(&self, zip_export_key: ObjectKey) -> FullyQualifiedObjectKey {
        self.application_storage
            .exports_storage
            .fully_qualified_key(&zip_export_key)
    }

    pub async fn update_environment_variables(
        &self,
        tx: &mut Transaction<RT>,
        changes: Vec<EnvVarChange>,
        secret_values: SecretValueComparison,
    ) -> anyhow::Result<EnvVarUpdate> {
        let app_def = BootstrapComponentsModel::new(tx)
            .load_definition_metadata(ComponentDefinitionId::Root)
            .await?;

        // Check which env vars are being deleted against required env vars.
        let unset_names: Vec<_> = changes
            .iter()
            .filter_map(|c| match c {
                EnvVarChange::Unset(name) => Some(name.to_string()),
                EnvVarChange::Set { .. } => None,
            })
            .collect();
        if !unset_names.is_empty() {
            let required_names = app_def.required_env_var_names();
            let blocked: Vec<_> = unset_names
                .iter()
                .filter(|name| required_names.contains(name))
                .cloned()
                .collect();
            if !blocked.is_empty() {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "RequiredEnvironmentVariable",
                    format!(
                        "Cannot delete required environment variables: {}. These are declared as \
                         required in the app definition.",
                        blocked.join(", ")
                    )
                ));
            }
        }

        // Two sets of one variable leave its final value ambiguous, so only
        // one is allowed. An unset and a set of the same variable are allowed:
        // unsets come first, which lets a request swap two variables' names.
        let mut set_vars: BTreeMap<EnvVarName, EnvVarValue> = BTreeMap::new();
        for change in &changes {
            if let EnvVarChange::Set { variable, .. } = change
                && set_vars
                    .insert(variable.name().clone(), variable.value().clone())
                    .is_some()
            {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "DuplicateEnvironmentVariable",
                    format!(
                        "Environment variable {} is set more than once in the same update.",
                        variable.name()
                    )
                ));
            }
        }
        validate_env_var_values(&set_vars, &app_def.env_vars)?;

        // The variable as it was before the first change to it and as it is
        // after the last, by name, in the order of the first change to each.
        let mut touched: Vec<(EnvVarName, Option<EnvVarSnapshot>, Option<EnvVarSnapshot>)> = vec![];
        let mut touched_index: BTreeMap<EnvVarName, usize> = BTreeMap::new();
        let mut record =
            |name: &EnvVarName, before: Option<EnvVarSnapshot>, after: Option<EnvVarSnapshot>| {
                match touched_index.get(name) {
                    Some(&i) => touched[i].2 = after,
                    None => {
                        touched_index.insert(name.clone(), touched.len());
                        touched.push((name.clone(), before, after));
                    },
                }
            };

        let mut audit_events = vec![];

        let mut model = EnvironmentVariablesModel::new(tx);
        for change in changes {
            match change {
                EnvVarChange::Set {
                    variable,
                    visibility,
                } => {
                    let name = variable.name().clone();
                    let value = variable.value().clone();
                    let existing = model.get_persisted(&name).await?;
                    let before = existing.as_ref().map(|existing| EnvVarSnapshot {
                        visibility: existing.visibility,
                        value: existing.variable.value().clone(),
                        detected: false,
                    });
                    let value_changed = match &existing {
                        None => true,
                        // Taking the same path whatever the value keeps a dry
                        // run's timing from confirming a guess of the secret.
                        Some(existing)
                            if secret_values == SecretValueComparison::Skip
                                && existing.visibility == Some(EnvVarVisibility::Secret) =>
                        {
                            true
                        },
                        Some(existing) => existing.variable.value() != &value,
                    };
                    let previous_visibility = existing.map(|existing| existing.visibility);
                    let chosen = visibility.or(previous_visibility.flatten());
                    let detected = match chosen {
                        Some(_) => None,
                        None => detect_visibility(&variable),
                    };
                    // Clients that write back every variable they listed
                    // (`env set --from-file`) would otherwise recreate the
                    // unchanged ones and log an update for each.
                    if !value_changed && previous_visibility == Some(chosen.or(detected)) {
                        record(&name, before.clone(), before);
                        continue;
                    }
                    model.delete(&name).await?;
                    let visibility = model
                        .create_with_visibility(
                            variable,
                            chosen.or(detected),
                            &self.system_env_var_names,
                        )
                        .await?
                        .visibility;
                    audit_events.push(match previous_visibility {
                        Some(previous_visibility) => {
                            DeploymentAuditLogEvent::UpdateEnvironmentVariable {
                                name: name.clone(),
                                visibility: Some(visibility),
                                previous_visibility: Some(previous_visibility),
                            }
                        },
                        None => DeploymentAuditLogEvent::CreateEnvironmentVariable {
                            name: name.clone(),
                            visibility: Some(visibility),
                        },
                    });
                    record(
                        &name,
                        before,
                        Some(EnvVarSnapshot {
                            visibility,
                            value,
                            detected: detected.is_some(),
                        }),
                    );
                },
                EnvVarChange::Unset(name) => {
                    let existing = model.delete(&name).await?;
                    if let Some(existing) = &existing {
                        audit_events.push(DeploymentAuditLogEvent::DeleteEnvironmentVariable {
                            name: name.clone(),
                            visibility: Some(existing.visibility),
                        });
                    }
                    let before = existing.map(|existing| EnvVarSnapshot {
                        visibility: existing.visibility,
                        value: existing.variable.value().clone(),
                        detected: false,
                    });
                    record(&name, before, None);
                },
            }
        }

        let all_env_vars = model.get_all().await?;

        anyhow::ensure!(all_env_vars.len() <= *ENV_VAR_LIMIT, env_var_limit_met(),);
        let total_size = env_var_total_size(&all_env_vars);
        anyhow::ensure!(
            total_size <= *ENV_VAR_TOTAL_SIZE_LIMIT,
            env_var_total_size_limit_met(total_size),
        );

        Self::reevaluate_existing_auth_config(self.runner().clone(), tx).await?;

        let outcomes = touched
            .into_iter()
            .map(|(name, before, after)| EnvVarChangeOutcome {
                value_changed: match (&before, &after) {
                    (Some(before), Some(_))
                        if secret_values == SecretValueComparison::Skip
                            && before.visibility == Some(EnvVarVisibility::Secret) =>
                    {
                        None
                    },
                    _ => {
                        Some(before.as_ref().map(|s| &s.value) != after.as_ref().map(|s| &s.value))
                    },
                },
                detected: after.as_ref().is_some_and(|s| s.detected),
                before: before.map(|s| EnvVarState {
                    visibility: s.visibility,
                }),
                after: after.map(|s| EnvVarState {
                    visibility: s.visibility,
                }),
                name,
            })
            .collect();

        Ok(EnvVarUpdate {
            audit_events,
            outcomes,
        })
    }

    pub async fn create_environment_variables(
        &self,
        tx: &mut Transaction<RT>,
        environment_variables: Vec<EnvironmentVariable>,
    ) -> anyhow::Result<Vec<DeploymentAuditLogEvent>> {
        let all_env_vars = EnvironmentVariablesModel::new(tx).get_all().await?;
        anyhow::ensure!(
            environment_variables.len() + all_env_vars.len() <= *ENV_VAR_LIMIT,
            env_var_limit_met(),
        );

        let app_def = BootstrapComponentsModel::new(tx)
            .load_definition_metadata(ComponentDefinitionId::Root)
            .await?;
        let new_vars: BTreeMap<EnvVarName, EnvVarValue> = environment_variables
            .iter()
            .map(|ev| (ev.name().clone(), ev.value().clone()))
            .collect();
        validate_env_var_values(&new_vars, &app_def.env_vars)?;

        let mut all_env_vars_with_new = all_env_vars;
        for ev in &environment_variables {
            all_env_vars_with_new.insert(ev.name().clone(), ev.value().clone());
        }
        let total_size = env_var_total_size(&all_env_vars_with_new);
        anyhow::ensure!(
            total_size <= *ENV_VAR_TOTAL_SIZE_LIMIT,
            env_var_total_size_limit_met(total_size),
        );
        let mut audit_events = Vec::with_capacity(environment_variables.len());
        for environment_variable in environment_variables {
            let name = environment_variable.name().to_owned();
            let visibility = self
                .create_one_environment_variable(tx, environment_variable)
                .await?;
            audit_events.push(DeploymentAuditLogEvent::CreateEnvironmentVariable {
                name,
                visibility: Some(visibility),
            });
        }
        Ok(audit_events)
    }

    async fn create_one_environment_variable(
        &self,
        tx: &mut Transaction<RT>,
        environment_variable: EnvironmentVariable,
    ) -> anyhow::Result<Option<EnvVarVisibility>> {
        let mut env_var_model = EnvironmentVariablesModel::new(tx);
        if env_var_model
            .get(environment_variable.name())
            .await?
            .is_some()
        {
            anyhow::bail!(env_var_name_not_unique(None));
        }
        Ok(env_var_model
            .create_with_visibility(environment_variable, None, &self.system_env_var_names)
            .await?
            .visibility)
    }

    pub async fn set_initial_environment_variables(
        &self,
        environment_variables: Vec<EnvironmentVariable>,
        identity: Identity,
        request_metadata: RequestMetadata,
    ) -> anyhow::Result<()> {
        let mut tx = self.begin(identity).await?;

        if !EnvironmentVariablesModel::new(&mut tx)
            .get_all()
            .await?
            .is_empty()
        {
            // This deployment already has environment variables, so don't try to initialize
            // them again
            return Ok(());
        }

        match self
            .create_environment_variables(&mut tx, environment_variables)
            .await
        {
            Ok(audit_events) => {
                self.commit_with_audit_log_events(
                    tx,
                    audit_events,
                    request_metadata,
                    "set_initial_env_vars",
                )
                .await?;
                Ok(())
            },
            Err(e) => {
                if e.is_bad_request() {
                    // This should not happen and likely means we have a bug in what we allow as
                    // project default env variables. Report the error but do not fail the request.
                    report_error(&mut anyhow::anyhow!(
                        "Error setting initial environment variables: {e}"
                    ))
                    .await;
                    Ok(())
                } else {
                    Err(e)
                }
            },
        }
    }

    pub async fn delete_environment_variable(
        &self,
        tx: &mut Transaction<RT>,
        id: ResolvedDocumentId,
    ) -> anyhow::Result<DeploymentAuditLogEvent> {
        let mut model = EnvironmentVariablesModel::new(tx);
        let Some(env_var) = model.get_by_id_legacy(id).await? else {
            anyhow::bail!(ErrorMetadata::bad_request(
                "EnvironmentVariableNotFound",
                "Environment variable not found"
            ));
        };
        let name = env_var.name().to_owned();
        let visibility = model
            .delete(&name)
            .await?
            .map(|existing| existing.visibility);
        Ok(DeploymentAuditLogEvent::DeleteEnvironmentVariable { name, visibility })
    }

    pub async fn set_canonical_url(
        &self,
        tx: &mut Transaction<RT>,
        canonical_url: CanonicalUrl,
    ) -> anyhow::Result<()> {
        CanonicalUrlsModel::new(tx)
            .set_canonical_url(canonical_url.request_destination, canonical_url.url)
            .await?;
        Self::reevaluate_existing_auth_config(self.runner().clone(), tx).await
    }

    pub async fn unset_canonical_url(
        &self,
        tx: &mut Transaction<RT>,
        request_destination: RequestDestination,
    ) -> anyhow::Result<()> {
        CanonicalUrlsModel::new(tx)
            .unset_canonical_url(request_destination)
            .await?;
        Self::reevaluate_existing_auth_config(self.runner().clone(), tx).await
    }

    #[fastrace::trace]
    pub async fn analyze(
        &self,
        udf_config: UdfConfig,
        new_modules: Vec<ModuleConfig>,
        node_source_package: Option<SourcePackage>,
        user_environment_variables: BTreeMap<EnvVarName, EnvVarValue>,
        system_env_var_overrides: BTreeMap<EnvVarName, EnvVarValue>,
    ) -> anyhow::Result<Result<BTreeMap<CanonicalizedModulePath, AnalyzedModule>, JsError>> {
        self.runner
            .analyze(
                udf_config,
                new_modules,
                node_source_package,
                user_environment_variables,
                system_env_var_overrides,
            )
            .await
    }

    fn _validate_user_defined_index_fields(
        &self,
        fields: IndexedFields,
    ) -> anyhow::Result<IndexedFields> {
        // Creation time is a special case of a system field. We check that
        // first to provide a more useful error message.
        anyhow::ensure!(
            !fields.contains(&CREATION_TIME_FIELD_PATH),
            index_validation_error::fields_contain_creation_time(),
        );

        // We do not allow system fields in user defined indexes.
        anyhow::ensure!(
            fields
                .iter()
                .flat_map(|fp| fp.fields())
                .all(|f| !f.is_system()),
            index_validation_error::field_name_reserved()
        );

        // Append _creationTime to the end of each index. This is so indexes have
        // default order that is more intuitive to the user.
        let mut fields: Vec<FieldPath> = fields.into();
        fields.push(CREATION_TIME_FIELD_PATH.clone());
        fields.try_into()
    }

    #[fastrace::trace]
    pub async fn evaluate_schema(&self, schema: ModuleConfig) -> anyhow::Result<DatabaseSchema> {
        self._evaluate_schema(schema).await.map_err(|e| {
            e.wrap_error_message(|msg| format!("Hit an error while evaluating your schema:\n{msg}"))
        })
    }

    #[fastrace::trace]
    async fn _evaluate_schema(&self, schema: ModuleConfig) -> anyhow::Result<DatabaseSchema> {
        let rng_seed = self.runtime().rng().random();
        let unix_timestamp = self.runtime().unix_timestamp();
        let mut schema = self
            .runner()
            .evaluate_schema(schema.source, schema.source_map, rng_seed, unix_timestamp)
            .await?;

        for table_schema in schema.tables.values_mut() {
            for index_schema in table_schema
                .indexes
                .values_mut()
                .chain(table_schema.staged_db_indexes.values_mut())
            {
                index_schema.fields =
                    self._validate_user_defined_index_fields(index_schema.fields.clone())?;
            }
        }

        schema.check_index_references()?;

        Ok(schema)
    }

    #[fastrace::trace]
    pub async fn get_evaluated_auth_config(
        runner: Arc<ApplicationFunctionRunner<RT>>,
        user_environment_variables: BTreeMap<EnvVarName, EnvVarValue>,
        system_env_var_overrides: BTreeMap<EnvVarName, EnvVarValue>,
        auth_config_module: Option<ModuleConfig>,
        config: &ConfigFile,
    ) -> anyhow::Result<Vec<AuthInfo>> {
        if let Some(auth_config_module) = auth_config_module {
            anyhow::ensure!(
                config.auth_info.is_none(),
                ErrorMetadata::bad_request(
                    "InvalidAuthConfig",
                    "Cannot set auth config in both auth config file and `convex.json`, remove it \
                     from `convex.json`"
                )
            );
            anyhow::ensure!(
                auth_config_module.environment != ModuleEnvironment::Node,
                "auth config file can't be analyzed in Node.js!"
            );
            let auth_config = Self::evaluate_auth_config(
                runner,
                user_environment_variables,
                system_env_var_overrides,
                auth_config_module,
                "The pushed auth config is invalid",
            )
            .await?;
            Ok(auth_config.providers)
        } else {
            config
                .auth_info
                .clone()
                .unwrap_or_default()
                .into_iter()
                .map(AuthInfo::try_from)
                .collect::<Result<Vec<_>, _>>()
        }
    }

    // This is only relevant to auth config set via `auth.config.js`.
    // Because legacy setups didn't use `auth.config.js` we do not
    // reset the auth config if `auth.config.js` is not present.
    pub async fn reevaluate_existing_auth_config(
        runner: Arc<ApplicationFunctionRunner<RT>>,
        tx: &mut Transaction<RT>,
    ) -> anyhow::Result<()> {
        let path = CanonicalizedComponentModulePath {
            component: ComponentId::Root,
            module_path: AUTH_CONFIG_FILE_NAME.parse()?,
        };
        let auth_config_metadata = ModuleModel::new(tx).get_metadata(path.clone()).await?;
        if let Some(auth_config_metadata) = auth_config_metadata {
            let environment = auth_config_metadata.environment;
            let auth_config_source = UncachedModuleLoader {
                modules_storage: runner.modules_storage.clone(),
            }
            .get_module(tx, path)
            .await?
            .context("Module has metadata but no source")?;
            let auth_config_module = ModuleConfig {
                path: AUTH_CONFIG_FILE_NAME.parse()?,
                source: auth_config_source.source.clone(),
                source_map: auth_config_source.source_map.clone(),
                environment,
            };
            let user_environment_variables = EnvironmentVariablesModel::new(tx).get_all().await?;
            let auth_config = Self::evaluate_auth_config(
                runner,
                user_environment_variables,
                system_env_var_overrides(tx).await?,
                auth_config_module,
                "This change would make the auth config invalid",
            )
            .await?;
            AuthInfoModel::new(tx).put(auth_config.providers).await?;
        }
        Ok(())
    }

    async fn evaluate_auth_config(
        runner: Arc<ApplicationFunctionRunner<RT>>,
        user_environment_variables: BTreeMap<EnvVarName, EnvVarValue>,
        system_env_var_overrides: BTreeMap<EnvVarName, EnvVarValue>,
        auth_config_module: ModuleConfig,
        explanation: &str,
    ) -> anyhow::Result<AuthConfig> {
        runner
            .evaluate_auth_config(
                auth_config_module.source,
                auth_config_module.source_map,
                user_environment_variables,
                system_env_var_overrides,
                explanation,
            )
            .await
    }

    #[fastrace::trace]
    pub async fn apply_config_with_retries(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        apply_config_args: ApplyConfigArgs,
    ) -> anyhow::Result<(ConfigMetadataAndSchema, OccRetryStats)> {
        let runner = self.runner.clone();
        self.execute_audited_with_occ_retries(
            identity,
            request_metadata,
            "apply_config",
            MAX_OCC_FAILURES,
            |tx| Self::_apply_config(runner.clone(), tx, apply_config_args.clone()).into(),
        )
        .await
        .map(|(config, commit)| (config, commit.occ_retry_stats))
    }

    #[fastrace::trace]
    async fn _apply_config(
        runner: Arc<ApplicationFunctionRunner<RT>>,
        tx: &mut Transaction<RT>,
        ApplyConfigArgs {
            auth_module,
            config_file,
            schema_id,
            modules,
            udf_config,
            source_package,
            analyze_results,
        }: ApplyConfigArgs,
    ) -> anyhow::Result<(ConfigMetadataAndSchema, Vec<DeploymentAuditLogEvent>)> {
        let schema_id = schema_id
            .map(|schema_id| {
                parse_schema_id(
                    &schema_id,
                    tx.table_mapping(),
                    TableNamespace::root_component(),
                )
                .context(invalid_schema_id(&schema_id))
            })
            .transpose()?;

        let user_environment_variables = EnvironmentVariablesModel::new(tx).get_all().await?;
        let system_env_var_overrides = system_env_var_overrides(tx).await?;
        let auth_providers = Self::get_evaluated_auth_config(
            runner,
            user_environment_variables,
            system_env_var_overrides,
            auth_module,
            &config_file,
        )
        .await?;

        let config_metadata = ConfigMetadata::from_file(config_file, auth_providers);

        let (config_diff, schema) = ConfigModel::new(tx, ComponentId::Root)
            .apply(
                config_metadata.clone(),
                modules,
                udf_config,
                Some(source_package),
                analyze_results,
                schema_id,
            )
            .await?;

        ComponentConfigModel::new(tx).disable_components().await?;

        Ok((
            ConfigMetadataAndSchema {
                config_metadata,
                schema,
            },
            vec![DeploymentAuditLogEvent::PushConfig { config_diff }],
        ))
    }

    #[fastrace::trace]
    pub async fn analyze_modules_with_auth_config(
        &self,
        udf_config: UdfConfig,
        modules: Vec<ModuleConfig>,
        node_source_package: Option<SourcePackage>,
        user_environment_variables: BTreeMap<EnvVarName, EnvVarValue>,
        system_env_var_overrides: BTreeMap<EnvVarName, EnvVarValue>,
    ) -> anyhow::Result<(
        Option<ModuleConfig>,
        BTreeMap<CanonicalizedModulePath, AnalyzedModule>,
    )> {
        // Don't analyze the auth config module
        let (auth_modules, analyzed_modules): (Vec<_>, Vec<_>) =
            modules.into_iter().partition(|module| {
                module.path.clone().canonicalize() == AUTH_CONFIG_FILE_NAME.parse().unwrap()
            });
        let auth_module = auth_modules.first();

        let mut analyze_result = self
            .analyze_modules(
                udf_config,
                analyzed_modules,
                node_source_package,
                user_environment_variables,
                system_env_var_overrides,
            )
            .await?;

        // Add an empty analyzed result for the auth config module
        if let Some(auth_module) = auth_module {
            analyze_result.insert(
                auth_module.path.clone().canonicalize(),
                AnalyzedModule::default(),
            );
        }
        Ok((auth_module.cloned(), analyze_result))
    }

    async fn upload_packages(
        &self,
        config: &ProjectConfig,
    ) -> anyhow::Result<(
        Option<ExternalDepsPackageId>,
        BTreeMap<ComponentDefinitionPath, PushSourcePackages>,
        Vec<ModuleConfig>,
    )> {
        let upload_limit = Arc::new(Semaphore::new(*APPLICATION_MAX_CONCURRENT_UPLOADS));

        let mut app_functions: Vec<ModuleConfig> =
            config.app_definition.changed_runtime_modules.clone();
        let root_future = async {
            let permit = upload_limit.acquire().await?;
            let external_deps_id_and_pkg = if !config.node_dependencies.is_empty() {
                let deps = self
                    .build_external_node_deps(config.node_dependencies.clone())
                    .await?;
                Some(deps)
            } else {
                None
            };
            if !config
                .app_definition
                .unchanged_runtime_module_hashes
                .is_empty()
            {
                let mut tx = self.begin(Identity::system()).await?;
                let module_metadata: BTreeMap<
                    CanonicalizedModulePath,
                    Arc<ParsedDocument<ModuleMetadata>>,
                > = ModuleModel::new(&mut tx)
                    .get_all_metadata(ComponentId::Root)
                    .await?
                    .into_iter()
                    .map(|module| (module.path.clone(), module))
                    .collect();
                let existing_app_modules = ModuleModel::new(&mut tx)
                    .get_application_modules(ComponentId::Root, self.modules_storage())
                    .await?;
                tx.into_token()?;

                // Add unchanged modules to app_functions
                for unchanged_module in config.app_definition.unchanged_runtime_module_hashes.iter()
                {
                    let canonicalized_module_path = unchanged_module.path.clone().canonicalize();
                    let Some(module) = existing_app_modules.get(&canonicalized_module_path) else {
                        anyhow::bail!(ErrorMetadata::conflict(
                            "MissingExistingModule",
                            "Could not find existing unchanged module."
                        ));
                    };
                    let Some(metadata) = module_metadata.get(&canonicalized_module_path) else {
                        anyhow::bail!(ErrorMetadata::conflict(
                            "MissingExistingModuleMetadata",
                            "Missing metadata for existing module."
                        ));
                    };
                    if metadata.sha256 != unchanged_module.sha256 {
                        anyhow::bail!(ErrorMetadata::conflict(
                            "ExistingModuleHashConflict",
                            "Existing module hash does not match."
                        ));
                    }
                    if metadata.environment != unchanged_module.environment {
                        anyhow::bail!(ErrorMetadata::conflict(
                            "ExistingModuleEnvConflict",
                            "Existing module environment does not match."
                        ));
                    }
                    app_functions.push(module.clone());
                }
            }
            let app_modules: Vec<ModuleConfig> = config
                .app_definition
                .all_modules(&app_functions)
                .cloned()
                .collect();
            let app_pkgs = self
                .upload_source_packages(
                    app_modules,
                    external_deps_id_and_pkg.clone(),
                    config.node_version,
                    config.node_default_memory_mb,
                )
                .await?;
            drop(permit);
            Ok((external_deps_id_and_pkg, app_pkgs))
        };

        let mut component_pkg_futures = JoinSet::new();
        for component_def in &config.component_definitions {
            let app = self.clone();
            let definition_path = component_def.definition_path.clone();
            let component_modules = component_def.modules().cloned().collect();
            let upload_limit = upload_limit.clone();
            let node_default_memory_mb = config.node_default_memory_mb;
            let component_pkg_future = async move {
                let permit = upload_limit.acquire().await?;
                // Components share the deployment's Lambda, so their Node actions
                // run and bill at the app's size.
                let component_pkgs = app
                    .upload_source_packages(component_modules, None, None, node_default_memory_mb)
                    .await?;
                drop(permit);
                anyhow::Ok((definition_path, component_pkgs))
            };
            component_pkg_futures.spawn("upload_package", component_pkg_future);
        }
        // `JoinSet::join_all` was added in tokio 1.40.0.
        let component_pkg_future = async {
            let mut result = Vec::with_capacity(config.component_definitions.len());
            while let Some(component_pkg) = component_pkg_futures.join_next().await {
                result.push(component_pkg??);
            }
            anyhow::Ok(result)
        };

        let ((external_deps, app_pkgs), component_pkgs) =
            tokio::try_join!(root_future, component_pkg_future)?;

        let mut isolate_size = PackageSize::default();
        let mut node_size = PackageSize::default();
        if let Some((_, ref pkg)) = external_deps {
            // The Node.js limit covers the external deps because the Lambda deployment
            // package bundles them with the Node.js modules.
            node_size += pkg.package_size;
        }
        for pkgs in iter::once(&app_pkgs).chain(component_pkgs.iter().map(|(_, pkgs)| pkgs)) {
            match pkgs {
                PushSourcePackages::Combined(pkg) => {
                    isolate_size += pkg.package_size;
                    node_size += pkg.package_size;
                },
                PushSourcePackages::Split { isolate, node } => {
                    isolate_size += isolate.package_size;
                    if let Some(node) = node {
                        node_size += node.package_size;
                    }
                },
            }
        }
        isolate_size.verify_size(SourcePackageEnvironment::Isolate)?;
        node_size.verify_size(SourcePackageEnvironment::Node)?;

        let mut component_definition_packages = BTreeMap::new();
        component_definition_packages.insert(ComponentDefinitionPath::root(), app_pkgs);
        for (definition_path, pkgs) in component_pkgs {
            anyhow::ensure!(component_definition_packages
                .insert(definition_path, pkgs)
                .is_none());
        }

        let external_deps_id = external_deps.map(|(id, _)| id);
        Ok((
            external_deps_id,
            component_definition_packages,
            app_functions,
        ))
    }

    // Helper method to call analyze and throw appropriate HttpError.
    #[fastrace::trace]
    pub async fn analyze_modules(
        &self,
        udf_config: UdfConfig,
        modules: Vec<ModuleConfig>,
        node_source_package: Option<SourcePackage>,
        user_environment_variables: BTreeMap<EnvVarName, EnvVarValue>,
        system_env_var_overrides: BTreeMap<EnvVarName, EnvVarValue>,
    ) -> anyhow::Result<BTreeMap<CanonicalizedModulePath, AnalyzedModule>> {
        let num_dep_modules = modules.iter().filter(|m| m.path.is_deps()).count();
        anyhow::ensure!(
            modules.len() - num_dep_modules <= *MAX_USER_MODULES,
            ErrorMetadata::bad_request(
                "InvalidModules",
                format!(
                    r#"Too many function files ({} > maximum {}) in "convex/". See our docs (https://docs.convex.dev/using/writing-convex-functions#using-libraries) for more details."#,
                    modules.len() - num_dep_modules,
                    *MAX_USER_MODULES
                ),
            )
        );
        // We exclude dependency modules from the user limit since they don't depend on
        // the developer. We don't expect dependencies to be more than the user defined
        // modules though. If we ever have crazy amount of dependency modules,
        // throw a system errors so we can debug.
        anyhow::ensure!(
            modules.len() <= 2 * *MAX_USER_MODULES,
            "Too many dependencies modules! Dependencies: {}, Total modules: {}",
            num_dep_modules,
            modules.len()
        );

        // Run analyze the modules to make sure they are valid.
        match self
            .analyze(
                udf_config,
                modules,
                node_source_package,
                user_environment_variables,
                system_env_var_overrides,
            )
            .await?
        {
            Ok(m) => Ok(m),
            Err(js_error) => {
                let e = ErrorMetadata::bad_request(
                    "InvalidModules",
                    format!(
                        "Loading the pushed modules encountered the following
    error:\n{js_error}"
                    ),
                );
                Err(anyhow::anyhow!(js_error).context(e))
            },
        }
    }

    pub async fn start_upload_for_snapshot_import(
        &self,
        identity: Identity,
    ) -> anyhow::Result<ClientDrivenUploadToken> {
        identity.require_operation(DeploymentOp::ImportBackups)?;
        let upload = self
            .application_storage
            .snapshot_imports_storage
            .start_client_driven_upload()
            .await?;
        Ok(upload)
    }

    pub async fn upload_part_for_snapshot_import(
        &self,
        identity: Identity,
        upload_token: ClientDrivenUploadToken,
        part_number: u16,
        part: Bytes,
    ) -> anyhow::Result<ClientDrivenUploadPartToken> {
        identity.require_operation(DeploymentOp::ImportBackups)?;
        let part_token = self
            .application_storage
            .snapshot_imports_storage
            .upload_part(upload_token, part_number, part)
            .await?;
        Ok(part_token)
    }

    pub async fn import_finish_upload(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        format: ImportFormat,
        mode: ImportMode,
        component_path: ComponentPath,
        upload_token: ClientDrivenUploadToken,
        part_tokens: Vec<ClientDrivenUploadPartToken>,
    ) -> anyhow::Result<DeveloperDocumentId> {
        identity.require_operation(DeploymentOp::ImportBackups)?;
        let fq_key = self
            .finish_snapshot_import_upload(upload_token, part_tokens)
            .await?;
        start_stored_import(
            self,
            identity,
            request_metadata,
            format,
            mode,
            component_path,
            fq_key,
            ImportRequestor::SnapshotImport,
        )
        .await
    }

    async fn finish_snapshot_import_upload(
        &self,
        upload_token: ClientDrivenUploadToken,
        part_tokens: Vec<ClientDrivenUploadPartToken>,
    ) -> anyhow::Result<FullyQualifiedObjectKey> {
        let storage = &self.application_storage.snapshot_imports_storage;
        let object_key = storage
            .finish_client_driven_upload(upload_token, part_tokens)
            .await?;
        Ok(storage.fully_qualified_key(&object_key))
    }

    pub async fn upload_snapshot_import(
        &self,
        body_stream: BoxStream<'_, anyhow::Result<Bytes>>,
    ) -> anyhow::Result<FullyQualifiedObjectKey> {
        let mut upload: Box<BufferedUpload> = self
            .application_storage
            .snapshot_imports_storage
            .start_upload()
            .await?;
        // unclear why this reassignment is necessary
        let mut body_stream = body_stream;
        upload.try_write_parallel(&mut body_stream).await?;
        drop(body_stream);
        let object_key = upload.complete().await?;
        Ok(self
            .application_storage
            .snapshot_imports_storage
            .fully_qualified_key(&object_key))
    }

    async fn upload_source_packages(
        &self,
        modules: Vec<ModuleConfig>,
        external_deps_id_and_pkg: Option<(ExternalDepsPackageId, ExternalDepsPackage)>,
        node_version: Option<NodeVersion>,
        node_default_memory_mb: Option<u32>,
    ) -> anyhow::Result<PushSourcePackages> {
        let (node_modules, isolate_modules): (Vec<_>, Vec<_>) = modules
            .into_iter()
            .partition(|m| m.environment == ModuleEnvironment::Node);
        let upload_isolate = self.upload_package(
            &isolate_modules,
            None,
            None,
            None,
            SourcePackageEnvironment::Isolate,
        );
        let upload_node = async {
            if node_modules.is_empty() {
                return Ok(None);
            }
            self.upload_package(
                &node_modules,
                external_deps_id_and_pkg,
                node_version,
                node_default_memory_mb,
                SourcePackageEnvironment::Node,
            )
            .await
            .map(Some)
        };
        let (isolate, node) = tokio::try_join!(upload_isolate, upload_node)?;
        Ok(PushSourcePackages::Split { isolate, node })
    }

    #[fastrace::trace]
    pub async fn upload_package(
        &self,
        modules: &Vec<ModuleConfig>,
        external_deps_id_and_pkg: Option<(ExternalDepsPackageId, ExternalDepsPackage)>,
        node_version: Option<NodeVersion>,
        node_default_memory_mb: Option<u32>,
        environment: SourcePackageEnvironment,
    ) -> anyhow::Result<SourcePackage> {
        // If there are any node actions, turn on the lambdas.
        if modules
            .iter()
            .any(|m| m.environment == ModuleEnvironment::Node)
        {
            self.runner().enable_actions()?;
        }

        tracing::info!(
            "Uploading package with {} modules to Storage",
            modules.len()
        );

        // Canonicalize the modules
        let package: BTreeMap<_, _> = modules
            .iter()
            .map(|m| (m.path.clone().canonicalize(), m))
            .collect();
        anyhow::ensure!(
            modules.len() == package.len(),
            ErrorMetadata::bad_request(
                "CanonicalizationConflict",
                "Multiple modules canonicalize to the same name.",
            )
        );

        let (external_deps_package_id, external_deps_pkg) = match external_deps_id_and_pkg {
            Some((id, pkg)) => (Some(id), Some(pkg)),
            _ => (None, None),
        };
        let (storage_key, sha256, package_size) = upload_package(
            package,
            self.application_storage.modules_storage.clone(),
            external_deps_pkg.map(|pkg| pkg.storage_key),
        )
        .await?;

        tracing::info!("Upload of {storage_key:?} successful");
        tracing::info!("Source package size ({environment}): {package_size}");
        log_source_package_size_bytes_total(package_size);

        Ok(SourcePackage {
            storage_key,
            sha256,
            external_deps_package_id,
            package_size,
            node_version,
            node_default_memory_mb,
            environment,
        })
    }

    // Clear all records for specified tables concurrently, potentially taking
    // multiple transactions for each.
    pub async fn clear_tables(
        &self,
        identity: &Identity,
        request_metadata: RequestMetadata,
        table_names: Vec<(ComponentPath, TableName)>,
        requestor: ImportRequestor,
        usage: FunctionUsageTracker,
    ) -> anyhow::Result<u64> {
        clear_tables(
            self,
            identity,
            request_metadata,
            table_names,
            requestor,
            usage,
        )
        .await
    }

    pub async fn execute_standalone_module(
        &self,
        request_context: RequestContext,
        module: ModuleConfig,
        args: SerializedArgs,
        identity: Identity,
        caller: FunctionCaller,
        component: ComponentId,
    ) -> anyhow::Result<Result<FunctionReturn, FunctionError>> {
        anyhow::ensure!(
            module.environment == ModuleEnvironment::Isolate,
            ErrorMetadata::bad_request(
                "InvalidTestQueryEnvironment",
                "Test queries must use the Convex runtime.",
            ),
        );
        let request_id = request_context.request_id.clone();
        let block_logging = self
            .log_visibility
            .should_redact_logs_and_error(
                &mut self.begin(identity.clone()).await?,
                identity.clone(),
                caller.allowed_visibility(),
            )
            .await?;

        // Write (and commit) the module source to S3.
        // This will become a dangling reference since the _modules entry won't
        // be committed to the database, but we have to deal with those anyway.
        let source_package = self
            .upload_package(
                &vec![module.clone()],
                None,
                None,
                None,
                SourcePackageEnvironment::Combined,
            )
            .await?;

        let mut tx = self.begin(identity.clone()).await?;
        let (user_environment_variables, system_env_var_overrides) = if component.is_root() {
            let user_environment_variables =
                EnvironmentVariablesModel::new(&mut tx).get_all().await?;
            (
                user_environment_variables,
                system_env_var_overrides(&mut tx).await?,
            )
        } else {
            (BTreeMap::new(), BTreeMap::new())
        };

        let mut udf_config_model = UdfConfigModel::new(&mut tx, component.into());
        let udf_config = match udf_config_model.get().await? {
            Some(udf_config) => (**udf_config).clone(),
            None => {
                // If there hasn't been a push
                // yet, act like the most recent version.
                let udf_config = UdfConfig {
                    server_version: Version::new(1000, 0, 0),
                    import_phase_rng_seed: self.runtime.rng().random(),
                    import_phase_unix_timestamp: self.runtime.unix_timestamp(),
                };
                udf_config_model.set(udf_config.clone()).await?;
                udf_config
            },
        };

        // 1. analyze the module
        // We can analyze this module by itself, without combining it with the existing
        // modules since this module should be self-contained and not import
        // from other modules.

        let analyze_results = self
            .analyze(
                udf_config.clone(),
                vec![module.clone()],
                Some(source_package.clone()),
                user_environment_variables,
                system_env_var_overrides,
            )
            .await?
            .map_err(|js_error| {
                let metadata = ErrorMetadata::bad_request(
                    "InvalidModules",
                    format!("Could not analyze the given module:\n{js_error}"),
                );
                anyhow::anyhow!(js_error).context(metadata)
            })?;

        let module_path = module.path.clone().canonicalize();
        let analyzed_module = analyze_results
            .get(&module_path)
            .ok_or_else(|| anyhow::anyhow!("Unexpectedly missing analyze result"))?
            .clone();

        // 2. get the function type
        let mut analyzed_function = None;
        for function in &analyzed_module.functions {
            if function.name.is_default_export() {
                analyzed_function = Some(function.clone());
            } else {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "InvalidTestQuery",
                    "Only `export default` is supported."
                ));
            }
        }
        let analyzed_function = analyzed_function.context(ErrorMetadata::bad_request(
            "InvalidTestQuery",
            "Default export is not a Convex function.",
        ))?;

        let source_package_id = SourcePackageModel::new(&mut tx, component.into())
            .put(source_package)
            .await?;

        // 3. Add the module
        let path = CanonicalizedComponentModulePath {
            component,
            module_path: module_path.clone(),
        };
        let module_id = ModuleModel::new(&mut tx)
            .get_metadata(path.clone())
            .await?
            .map(|m| m.id());
        ModuleModel::new(&mut tx)
            .put(
                module_id,
                path,
                module.source,
                source_package_id,
                module.source_map,
                Some(analyzed_module),
                ModuleEnvironment::Isolate,
            )
            .await?;

        // 4. run the function within the transaction
        let function_name = FunctionName::default_export();
        let component_path =
            BootstrapComponentsModel::new(&mut tx).must_component_path(component)?;
        let path = CanonicalizedComponentFunctionPath {
            component: component_path,
            udf_path: CanonicalizedUdfPath::new(module_path, function_name),
        };
        let (result, log_lines) = match analyzed_function.udf_type {
            UdfType::Query => {
                self.runner
                    .run_query_without_caching(request_context, tx, path, args, caller)
                    .await
            },
            UdfType::Mutation => {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "UnsupportedTestQuery",
                    "Mutations are not supported in the REPL yet."
                ))
            },
            UdfType::Action => {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "UnsupportedTestQuery",
                    "Actions are not supported in the REPL yet."
                ))
            },
            UdfType::HttpAction => {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "UnsupportedTestQuery",
                    "HTTP actions are not supported in the REPL yet."
                ))
            },
            UdfType::Init => anyhow::bail!("Unexpected init function"),
        }?;
        let log_lines = RedactedLogLines::from_log_lines(log_lines, block_logging);
        Ok(match result {
            Ok(value) => Ok(FunctionReturn { value, log_lines }),
            Err(error) => Err(FunctionError {
                error: RedactedJsError::from_js_error(error, block_logging, request_id),
                log_lines,
            }),
        })
    }

    #[fastrace::trace]
    pub async fn build_external_node_deps(
        &self,
        deps: Vec<NodeDependency>,
    ) -> anyhow::Result<(ExternalDepsPackageId, ExternalDepsPackage)> {
        // Check cache to see if we've built this package recently
        let mut tx = self.begin(Identity::system()).await?;
        let mut model = ExternalPackagesModel::new(&mut tx);
        let cached_match = model.get_cached_package_match(deps.clone()).await?;
        if let Some((cached_id, cached_pkg)) = cached_match {
            tracing::info!("Cache hit for external deps package!");
            log_external_deps_package(true);
            return Ok((cached_id, cached_pkg));
        } else {
            log_external_deps_package(false);
            tracing::info!("Cache miss for external deps package, running build_deps...");
        }

        let result = self.runner().build_deps(deps).await?;
        let pkg = match result {
            Ok(pkg) => pkg,
            Err(js_error) => {
                let e = ErrorMetadata::bad_request(
                    "InvalidExternalModules",
                    format!(
                        "Loading the pushed modules encountered the following error:\n{js_error}"
                    ),
                );
                return Err(anyhow::anyhow!(js_error).context(e));
            },
        };

        // Write package to system table
        let id = self._upload_external_deps_package(pkg.clone()).await?;
        Ok((id, pkg))
    }

    #[fastrace::trace]
    async fn _upload_external_deps_package(
        &self,
        external_deps_package: ExternalDepsPackage,
    ) -> anyhow::Result<ExternalDepsPackageId> {
        let mut tx = self.begin(Identity::system()).await?;
        let mut model = ExternalPackagesModel::new(&mut tx);
        let result = model.put(external_deps_package).await?;
        self.commit(tx, "upload_exteral_deps_package").await?;
        Ok(result)
    }

    /// Deletes the given user tables in one transaction.
    /// Returns the total number of documents in all tables deleted.
    pub async fn delete_tables(
        &self,
        identity: &Identity,
        request_metadata: RequestMetadata,
        table_names: Vec<TableName>,
        component_id: ComponentId,
    ) -> anyhow::Result<u64> {
        let table_namespace = TableNamespace::from(component_id);
        let mut tx = self.begin(identity.clone()).await?;
        let mut count = 0;
        for table_name in &table_names {
            anyhow::ensure!(
                !table_name.is_system(),
                "cannot delete system table {table_name}"
            );
            let mut table_model = TableModel::new(&mut tx);
            count += table_model.must_count(table_namespace, table_name).await?;
            table_model
                .delete_active_table(table_namespace, table_name.clone())
                .await?;
        }
        let component = tx.must_component_path(component_id)?;
        self.commit_with_audit_log_events(
            tx,
            vec![DeploymentAuditLogEvent::DeleteTables {
                component_id: component_id.serialize_to_string(),
                component,
                table_names,
            }],
            request_metadata,
            "delete_tables",
        )
        .await?;
        Ok(count)
    }

    pub async fn delete_component(
        &self,
        identity: &Identity,
        request_metadata: RequestMetadata,
        component_id: ComponentId,
    ) -> anyhow::Result<()> {
        let mut tx = self.begin(identity.clone()).await?;
        let cid = component_id.serialize_to_string();
        let component = tx.must_component_path(component_id)?;
        ComponentConfigModel::new(&mut tx)
            .delete_component(component_id)
            .await?;
        self.commit_with_audit_log_events(
            tx,
            vec![DeploymentAuditLogEvent::DeleteComponent {
                component_id: cid,
                component,
            }],
            request_metadata,
            "delete_component",
        )
        .await?;
        Ok(())
    }

    /// Add system indexes if they do not already exist and update
    /// existing indexes if needed.
    pub async fn _add_system_indexes(
        &self,
        identity: &Identity,
        indexes: BTreeMap<IndexName, IndexedFields>,
    ) -> anyhow::Result<()> {
        let mut tx = self.begin(identity.clone()).await?;
        let namespace = TableNamespace::by_component_TODO();
        for (index_name, index_fields) in indexes.into_iter() {
            let index_fields = self._validate_user_defined_index_fields(index_fields)?;
            let existing_index_metadata = {
                let mut model = IndexModel::new(&mut tx);
                model
                    .pending_index_metadata(namespace, &index_name)?
                    .or(model.enabled_index_metadata(namespace, &index_name)?)
            };
            if let Some(existing_index_metadata) = existing_index_metadata {
                if let IndexConfig::Database { spec, .. } = &existing_index_metadata.config
                    && spec.fields == index_fields
                {
                    continue;
                }
                IndexModel::new(&mut tx)
                    .drop_index(existing_index_metadata.id())
                    .await?;
            }
            let index_metadata =
                IndexMetadata::new_backfilling(*tx.begin_timestamp(), index_name, index_fields);
            IndexModel::new(&mut tx)
                .add_system_index(namespace, index_metadata)
                .await?;
        }
        self.commit(tx, "add_system_indexes").await?;
        Ok(())
    }

    async fn bail_if_not_running(&self) -> anyhow::Result<()> {
        let backend_state = BackendStateModel::new(&mut self.begin(Identity::Unknown(None)).await?)
            .get_backend_state()
            .await?;
        if backend_state.is_stopped() {
            anyhow::bail!(ErrorMetadata::bad_request(
                "BackendIsNotRunning",
                "Cannot perform this operation when the backend is not running"
            ));
        }
        Ok(())
    }

    pub async fn store_file(
        &self,
        component: ComponentId,
        content_length: Option<ContentLength>,
        content_type: Option<ContentType>,
        expected_sha256: Option<Sha256Digest>,
        body: BoxStream<'_, anyhow::Result<Bytes>>,
    ) -> anyhow::Result<DeveloperDocumentId> {
        self.bail_if_not_running().await?;
        let storage_id = self
            .file_storage
            .store_file(
                component.into(),
                content_length,
                content_type,
                body,
                expected_sha256,
                &self.usage_counter,
            )
            .await?;
        Ok(storage_id)
    }

    pub async fn store_file_entry(
        &self,
        component: ComponentId,
        entry: FileStorageEntry,
    ) -> anyhow::Result<DeveloperDocumentId> {
        let storage_id = self
            .file_storage
            .store_entry(component.into(), entry, &self.usage_counter)
            .await?;
        Ok(storage_id)
    }

    pub async fn get_file_entry(
        &self,
        component: ComponentId,
        storage_id: FileStorageId,
    ) -> anyhow::Result<FileStorageEntry> {
        let mut file_storage_tx = self.begin(Identity::system()).await?;

        let Some(file_entry) = self
            .file_storage
            .transactional_file_storage
            // The transaction is not part of UDF so use the global usage counters.
            .get_file_entry(&mut file_storage_tx, component.into(), storage_id.clone())
            .await?
        else {
            return Err(ErrorMetadata::not_found(
                "FileNotFound",
                format!("File {storage_id} not found"),
            )
            .into());
        };
        Ok(file_entry)
    }

    pub async fn get_file(
        &self,
        component: ComponentId,
        storage_id: FileStorageId,
    ) -> anyhow::Result<FileStream> {
        self.bail_if_not_running().await?;
        let mut file_storage_tx = self.begin(Identity::system()).await?;
        let Some(parsed_doc) = FileStorageModel::new(&mut file_storage_tx, component.into())
            .get_file(storage_id.clone())
            .await?
        else {
            return Err(ErrorMetadata::not_found(
                "FileNotFound",
                format!("File {storage_id} not found"),
            )
            .into());
        };
        let Some(component_path) = file_storage_tx.get_component_path(component) else {
            return Err(ErrorMetadata::not_found(
                "FileNotFound",
                format!("Component {component:?} not found"),
            )
            .into());
        };
        let doc_id = parsed_doc.developer_id().to_string();
        let file_entry = parsed_doc.into_value();
        let mut file_stream = self
            .file_storage
            .transactional_file_storage
            // The transaction is not part of UDF so use the global usage counters.
            .get_file_stream(component_path, file_entry, self.usage_counter.clone())
            .await?;
        let log_manager_client = self.log_manager_client.clone();
        file_stream.add_on_complete(Box::new(move |egress_bytes| {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system time before epoch");
            log_manager_client.send_logs(vec![LogEvent {
                timestamp: UnixTimestamp::from_millis(now.as_millis() as u64),
                event: StructuredLogEvent::StorageApiBandwidth {
                    storage_id: doc_id,
                    egress_bytes,
                },
            }]);
        }));
        Ok(file_stream)
    }

    pub async fn get_file_range(
        &self,
        component: ComponentId,
        storage_id: FileStorageId,
        bytes_range: (Bound<u64>, Bound<u64>),
    ) -> anyhow::Result<FileStream> {
        self.bail_if_not_running().await?;
        let mut file_storage_tx = self.begin(Identity::system()).await?;

        let Some(parsed_doc) = FileStorageModel::new(&mut file_storage_tx, component.into())
            .get_file(storage_id.clone())
            .await?
        else {
            return Err(ErrorMetadata::not_found(
                "FileNotFound",
                format!("File {storage_id} not found"),
            )
            .into());
        };
        let Some(component_path) = file_storage_tx.get_component_path(component) else {
            return Err(ErrorMetadata::not_found(
                "FileNotFound",
                format!("Component {component:?} not found"),
            )
            .into());
        };
        let doc_id = parsed_doc.developer_id().to_string();
        let file_entry = parsed_doc.into_value();
        let mut file_stream = self
            .file_storage
            .transactional_file_storage
            // The transaction is not part of UDF so use the global usage counters.
            .get_file_range_stream(
                component_path,
                file_entry,
                bytes_range,
                self.usage_counter.clone(),
            )
            .await?;
        let log_manager_client = self.log_manager_client.clone();
        file_stream.add_on_complete(Box::new(move |egress_bytes| {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system time before epoch");
            log_manager_client.send_logs(vec![LogEvent {
                timestamp: UnixTimestamp::from_millis(now.as_millis() as u64),
                event: StructuredLogEvent::StorageApiBandwidth {
                    storage_id: doc_id,
                    egress_bytes,
                },
            }]);
        }));
        Ok(file_stream)
    }

    pub async fn authenticate(
        &self,
        token: AuthenticationToken,
        validate_time: SystemTime,
    ) -> anyhow::Result<Identity> {
        let identity = match token {
            AuthenticationToken::Admin(token, acting_as) => {
                let admin_identity = self
                    .app_auth()
                    .check_key(RawDeploymentCredential::new(token))
                    .await?;

                match acting_as {
                    Some(acting_user) => {
                        // Act as the given user
                        let Identity::DeploymentAdmin(i) = admin_identity else {
                            anyhow::bail!(
                                "Admin identity returned from check_admin_key was not an admin."
                            );
                        };
                        Identity::ActingUser(i, acting_user.into())
                    },
                    None => admin_identity,
                }
            },
            AuthenticationToken::User(id_token) => {
                let mut tx = self.begin(Identity::system()).await?;
                let auth_infos = AuthInfoModel::new(&mut tx).get().await?;

                let auth_info_values: Vec<_> = auth_infos
                    .into_iter()
                    .map(|auth_info| auth_info.into_value())
                    .collect();

                let should_redact_errors = self
                    .log_visibility
                    .should_redact_logs_and_error(
                        &mut tx,
                        Identity::Unknown(None),
                        AllowedVisibility::PublicOnly,
                    )
                    .await?;

                let identity_result = validate_id_token(
                    // This is any JWT.
                    AuthIdToken(id_token),
                    self.oidc_http_client
                        .clone()
                        .for_purpose(ClientPurpose::ProviderMetadata),
                    auth_info_values,
                    validate_time,
                    should_redact_errors,
                )
                .await;

                Identity::user(identity_result?)
            },
            AuthenticationToken::None => Identity::Unknown(None),
        };
        Ok(identity)
    }

    pub async fn validate_component_id(
        &self,
        identity: Identity,
        component_id: ComponentId,
    ) -> anyhow::Result<()> {
        let mut tx = self.begin(identity).await?;
        anyhow::ensure!(
            tx.get_component_path(component_id).is_some(),
            "Component {component_id:?} not found"
        );
        Ok(())
    }

    pub async fn delete_scheduled_jobs_table(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        component_id: ComponentId,
    ) -> anyhow::Result<()> {
        identity.require_operation(DeploymentOp::WriteData)?;
        let mut tx = self.begin(identity).await?;
        let mut model = TableModel::new(&mut tx);
        model
            .replace_with_empty_table(ScheduledJobsTable, component_id.into())
            .await?;
        model
            .replace_with_empty_table(ScheduledJobArgsTable, component_id.into())
            .await?;
        let component = tx.must_component_path(component_id)?;
        self.commit_with_audit_log_events(
            tx,
            vec![DeploymentAuditLogEvent::DeleteScheduledJobsTable {
                component_id: component_id.serialize_to_string(),
                component,
            }],
            request_metadata,
            "delete_scheduled_jobs_table",
        )
        .await?;
        Ok(())
    }

    pub async fn cancel_all_jobs(
        &self,
        component_id: ComponentId,
        path: Option<CanonicalizedComponentFunctionPath>,
        identity: Identity,
        request_metadata: RequestMetadata,
        start_next_ts: Option<Timestamp>,
        end_next_ts: Option<Timestamp>,
    ) -> anyhow::Result<()> {
        loop {
            let count = self
                .execute_with_audit_log_events_and_occ_retries(
                    identity.clone(),
                    request_metadata.clone(),
                    "application_cancel_all_jobs",
                    |tx| {
                        Self::_cancel_all_jobs(
                            tx,
                            component_id,
                            path.clone(),
                            *MAX_JOBS_CANCEL_BATCH,
                            start_next_ts,
                            end_next_ts,
                        )
                        .into()
                    },
                )
                .await?;
            if count < *MAX_JOBS_CANCEL_BATCH {
                break;
            }
        }
        Ok(())
    }

    async fn _cancel_all_jobs(
        tx: &mut Transaction<RT>,
        component_id: ComponentId,
        path: Option<CanonicalizedComponentFunctionPath>,
        max_jobs: usize,
        start_next_ts: Option<Timestamp>,
        end_next_ts: Option<Timestamp>,
    ) -> anyhow::Result<(usize, Vec<DeploymentAuditLogEvent>)> {
        let count = SchedulerModel::new(tx, component_id.into())
            .cancel_all(path, max_jobs, start_next_ts, end_next_ts)
            .await?;
        let component = tx.must_component_path(component_id)?;
        let events = if count > 0 {
            vec![DeploymentAuditLogEvent::CancelAllScheduledFunctions {
                component_id: component_id.serialize_to_string(),
                component,
            }]
        } else {
            vec![]
        };
        Ok((count, events))
    }

    /// Commit a transaction and send audit log events to the log manager if the
    /// transaction commits successfully.
    pub async fn commit_with_audit_log_events(
        &self,
        transaction: Transaction<RT>,
        events: Vec<DeploymentAuditLogEvent>,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
    ) -> anyhow::Result<Timestamp> {
        self.commit_with_audit_log_events_with_member_override(
            transaction,
            events,
            None,
            request_metadata,
            write_source,
        )
        .await
    }

    /// System tasks can attribute changes to the member who initiated them
    /// while retaining their system identity for authorization.
    pub async fn commit_with_audit_log_events_with_member_override(
        &self,
        transaction: Transaction<RT>,
        events: Vec<DeploymentAuditLogEvent>,
        member_id_override: Option<MemberId>,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
    ) -> anyhow::Result<Timestamp> {
        Self::commit_audit_events(
            &self.database,
            &self.log_manager_client,
            transaction,
            events,
            member_id_override,
            request_metadata,
            write_source,
        )
        .await
    }

    async fn commit_audit_events(
        database: &Database<RT>,
        log_sender: &dyn LogSender,
        mut transaction: Transaction<RT>,
        events: Vec<DeploymentAuditLogEvent>,
        member_id_override: Option<MemberId>,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
    ) -> anyhow::Result<Timestamp> {
        if member_id_override.is_some() && !transaction.identity().is_system() {
            anyhow::bail!(ErrorMetadata::forbidden(
                "MemberIdOverrideRequiresSystemIdentity",
                "Only system identities can override the audit log member ID.",
            ));
        }
        DeploymentAuditLogModel::new(&mut transaction)
            .insert_with_member_override(events.clone(), member_id_override, &request_metadata)
            .await?;
        let ts = database.commit(transaction, write_source).await?;
        Self::send_audit_logs(log_sender, events, ts)?;
        Ok(ts)
    }

    // TODO CX-5139 Remove this when audit logs are being processed in LogManager.
    fn send_audit_logs(
        log_sender: &dyn LogSender,
        events: Vec<DeploymentAuditLogEvent>,
        ts: Timestamp,
    ) -> anyhow::Result<()> {
        let logs = events
            .into_iter()
            .map(|event| {
                DeploymentAuditLogEvent::to_log_event(event, UnixTimestamp::from_nanos(ts.into()))
            })
            .try_collect()?;
        log_sender.send_logs(logs);
        Ok(())
    }

    // TODO CX-5139 Remove this when audit logs are being processed in LogManager.
    async fn insert_deployment_audit_log_events<'b, F, T>(
        tx: &mut Transaction<RT>,
        f: F,
        request_metadata: RequestMetadata,
    ) -> anyhow::Result<(T, Vec<DeploymentAuditLogEvent>)>
    where
        T: Send,
        F: Send + Sync,
        F: for<'c> Fn(
            &'c mut Transaction<RT>,
        )
            -> ShortBoxFuture<'c, 'b, anyhow::Result<(T, Vec<DeploymentAuditLogEvent>)>>,
    {
        let (t, events) = f(tx).0.await?;
        DeploymentAuditLogModel::new(tx)
            .insert(events.clone(), &request_metadata)
            .await?;
        Ok((t, events))
    }

    async fn execute_with_audit_log_events_and_overloaded_retries<'a, F, T>(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
        f: F,
    ) -> anyhow::Result<T>
    where
        F: Send + Sync,
        T: Send,
        F: for<'b> Fn(
            &'b mut Transaction<RT>,
        )
            -> ShortBoxFuture<'b, 'a, anyhow::Result<(T, Vec<DeploymentAuditLogEvent>)>>,
    {
        let (ts, (value, events), _) = self
            .database
            .execute_with_overloaded_retries(
                identity,
                FunctionUsageTracker::new(),
                write_source,
                |tx| {
                    Self::insert_deployment_audit_log_events(tx, &f, request_metadata.clone())
                        .into()
                },
            )
            .await?;
        Self::send_audit_logs(&self.log_manager_client, events, ts)?;
        Ok(value)
    }

    /// [`Self::execute_audited_with_occ_retries`] with the default OCC retry
    /// limit, for callers that need only `f`'s result.
    pub async fn execute_with_audit_log_events_and_occ_retries<'a, F, T>(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
        f: F,
    ) -> anyhow::Result<T>
    where
        F: Send + Sync,
        T: Send + 'static,
        F: for<'b> Fn(
            &'b mut Transaction<RT>,
        )
            -> ShortBoxFuture<'b, 'a, anyhow::Result<(T, Vec<DeploymentAuditLogEvent>)>>,
    {
        self.execute_audited_with_occ_retries(
            identity,
            request_metadata,
            write_source,
            MAX_OCC_FAILURES,
            f,
        )
        .await
        .map(|(t, _)| t)
    }

    /// Runs `f` in a transaction, retrying up to `max_occ_failures` times on
    /// OCC conflicts, and records the audit log events `f` returns as
    /// documents in the same transaction. The events reach the log manager
    /// only after the commit succeeds, stamped with the commit timestamp.
    pub async fn execute_audited_with_occ_retries<'a, F, T>(
        &self,
        identity: Identity,
        request_metadata: RequestMetadata,
        write_source: impl Into<WriteSource>,
        max_occ_failures: u32,
        f: F,
    ) -> anyhow::Result<(T, AuditedCommit)>
    where
        F: Send + Sync,
        T: Send + 'static,
        F: for<'b> Fn(
            &'b mut Transaction<RT>,
        )
            -> ShortBoxFuture<'b, 'a, anyhow::Result<(T, Vec<DeploymentAuditLogEvent>)>>,
    {
        let (ts, (t, events), occ_retry_stats) = self
            .database
            .execute_with_occ_retries(
                identity,
                FunctionUsageTracker::new(),
                max_occ_failures,
                write_source,
                |tx| {
                    Self::insert_deployment_audit_log_events(tx, &f, request_metadata.clone())
                        .into()
                },
            )
            .await?;
        Self::send_audit_logs(&self.log_manager_client, events, ts)?;
        Ok((
            t,
            AuditedCommit {
                ts,
                occ_retry_stats,
            },
        ))
    }

    pub async fn execute_with_occ_retries<'a, T, F>(
        &'a self,
        identity: Identity,
        usage: FunctionUsageTracker,
        max_failures: u32,
        write_source: impl Into<WriteSource>,
        f: F,
    ) -> anyhow::Result<(Timestamp, T)>
    where
        F: Send + Sync,
        T: Send + 'static,
        F: for<'b> Fn(&'b mut Transaction<RT>) -> ShortBoxFuture<'b, 'a, anyhow::Result<T>>,
    {
        self.database
            .execute_with_occ_retries(identity, usage, max_failures, write_source, f)
            .await
            .map(|(ts, t, _)| (ts, t))
    }

    pub async fn lookup_function_handle(
        &self,
        identity: Identity,
        handle: FunctionHandle,
    ) -> anyhow::Result<CanonicalizedComponentFunctionPath> {
        let mut tx = self.begin(identity).await?;
        FunctionHandlesModel::new(&mut tx).lookup(handle).await
    }

    pub async fn canonicalized_function_path(
        &self,
        identity: Identity,
        component_id: ComponentId,
        path: Option<String>,
        reference: Option<String>,
        function_handle: Option<String>,
    ) -> anyhow::Result<CanonicalizedComponentFunctionPath> {
        if let Some(function_handle) = function_handle {
            let handle = function_handle.parse()?;
            return self.lookup_function_handle(identity, handle).await;
        }
        let reference = match (path, reference) {
            (None, None) => anyhow::bail!(ErrorMetadata::bad_request(
                "MissingUdfPathOrFunctionReference",
                "Missing UDF path or function reference. One must be provided."
            )),
            (Some(path), None) => Reference::Function(path.parse()?),
            (None, Some(reference)) => reference.parse()?,
            (Some(_), Some(_)) => anyhow::bail!(ErrorMetadata::bad_request(
                "InvalidUdfPathOrFunctionReference",
                "Both UDF path and function reference provided. Only one must be provided."
            )),
        };
        // Reading from a separate transaction here is safe because the component id to
        // component path mapping is stable.
        let mut tx = self.begin(identity).await?;
        let mut components_model = ComponentsModel::new(&mut tx);
        let resource = components_model
            .resolve(component_id, None, &reference)
            .await?;
        let path = match resource {
            Resource::Function(path) => path,
            Resource::Value(_) | Resource::ResolvedSystemUdf(_) => {
                anyhow::bail!("Resource type not supported for internal query")
            },
        };
        Ok(path)
    }

    pub fn files_storage(&self) -> Arc<dyn Storage> {
        self.application_storage.files_storage.clone()
    }

    /// Add hidden primary key indexes for the given tables. Developers do not
    /// have access to these indexes.
    pub async fn add_primary_key_indexes(
        &self,
        identity: &Identity,
        indexes: BTreeMap<TableName, PrimaryKey>,
    ) -> anyhow::Result<()> {
        let indexes: BTreeMap<IndexName, IndexedFields> = indexes
            .into_iter()
            .map(|(table_name, primary_key)| {
                let index_name = IndexName::new_reserved(
                    table_name,
                    AIRBYTE_PRIMARY_KEY_INDEX_DESCRIPTOR.clone(),
                )?;
                let index_fields = primary_key.into_indexed_fields();
                Ok((index_name, index_fields))
            })
            .collect::<anyhow::Result<_>>()?;
        self._add_system_indexes(identity, indexes).await?;
        Ok(())
    }

    pub async fn wait_for_primary_key_indexes_ready(
        &self,
        identity: Identity,
        indexes: BTreeSet<TableName>,
    ) -> anyhow::Result<()> {
        loop {
            let mut tx = self.begin(identity.clone()).await?;
            if AirbyteImportModel::new(&mut tx)
                .primary_key_indexes_ready(&indexes)
                .await?
            {
                return Ok(());
            }
            let token = tx.into_token()?;
            self.database
                .subscribe_and_wait_for_invalidation(token)
                .await?;
        }
    }

    /// Return if the primary key indexes for the given tables have finished
    /// backfilling.
    pub async fn primary_key_indexes_ready(
        &self,
        identity: Identity,
        indexes: BTreeSet<TableName>,
    ) -> anyhow::Result<bool> {
        let mut tx = self.begin(identity).await?;
        AirbyteImportModel::new(&mut tx)
            .primary_key_indexes_ready(&indexes)
            .await
    }

    /// Inserts, replaces, or deletes the Airbyte record, depending on the sync
    /// mode.
    async fn process_record(
        &self,
        tx: &mut Transaction<RT>,
        record: AirbyteRecord,
        stream: &ValidatedAirbyteStream,
    ) -> anyhow::Result<()> {
        let table_name = record.table_name().clone();
        let namespace = TableNamespace::by_component_TODO();
        let deleted = record.deleted();
        let object = record.into_object();
        match stream {
            ValidatedAirbyteStream::Append => {
                UserFacingModel::new(tx, namespace)
                    .insert(table_name.clone(), object.clone())
                    .await?;
                Ok::<(), anyhow::Error>(())
            },
            ValidatedAirbyteStream::Dedup(primary_key) => {
                // Get the current value of the record based on the primary key
                let mut range = Vec::new();
                for field_path in primary_key.clone().into_indexed_fields().iter() {
                    let value = object
                        .get_path(field_path)
                        .context(ErrorMetadata::bad_request(
                            "MissingPrimaryKeyValue",
                            format!("Missing value for primary key field: {field_path:?}."),
                        ))?;
                    let range_expression =
                        IndexRangeExpression::Eq(field_path.clone(), value.clone().into());
                    range.push(range_expression)
                }
                let index_range = IndexRange {
                    index_name: IndexName::new_reserved(
                        table_name.clone(),
                        AIRBYTE_PRIMARY_KEY_INDEX_DESCRIPTOR.clone(),
                    )?,
                    range,
                    order: Order::Asc,
                };
                let query = common::query::Query::index_range(index_range);
                let mut query_stream = ResolvedQuery::new(tx, namespace, query)?;
                // Replace or delete the record or insert if there is no existing record that
                // matches this value for the primary key.
                if let Some(doc) = query_stream.expect_at_most_one(tx).await? {
                    let doc_id = DeveloperDocumentId::from(doc.id());
                    if deleted {
                        UserFacingModel::new(tx, namespace).delete(doc_id).await?;
                    } else {
                        UserFacingModel::new(tx, namespace)
                            .replace(doc_id, object.clone())
                            .await?;
                    }
                } else {
                    UserFacingModel::new(tx, namespace)
                        .insert(table_name.clone(), object.clone())
                        .await?;
                }
                Ok(())
            },
        }
    }

    /// Insert airbyte record messages into the table for the stream.
    pub async fn import_airbyte_records(
        &self,
        identity: &Identity,
        records: Vec<AirbyteRecord>,
        tables: BTreeMap<TableName, ValidatedAirbyteStream>,
        usage: FunctionUsageTracker,
    ) -> anyhow::Result<u64> {
        let usage = usage.without_v1_database_ingress();
        let mut tx = self
            .database
            .begin_with_usage(identity.clone(), usage.clone())
            .await?;
        let mut num_records_written = 0u64;
        for record in records {
            let table_name = record.table_name();
            let stream = tables.get(table_name).context(ErrorMetadata::bad_request(
                "MissingStream",
                format!("Missing stream for table {table_name}"),
            ))?;
            let insert_fut = self.process_record(&mut tx, record.clone(), stream);
            match insert_fut.await {
                Ok(()) => {
                    num_records_written += 1;
                },
                Err(e) if e.is_pagination_limit() => {
                    self.commit(tx, "airbyte_write_page").await?;
                    tx = self
                        .database
                        .begin_with_usage(identity.clone(), usage.clone())
                        .await?;
                    self.process_record(&mut tx, record, stream).await?;
                    num_records_written += 1;
                },
                Err(e) => anyhow::bail!(e),
            }
        }
        self.commit(tx, "app_private_import_airbyte").await?;
        Ok(num_records_written)
    }

    pub async fn apply_fivetran_operations(
        &self,
        identity: &Identity,
        rows: Vec<BatchWriteRow>,
        usage: FunctionUsageTracker,
    ) -> anyhow::Result<()> {
        let usage = usage.without_v1_database_ingress();
        let mut tx = self
            .database
            .begin_with_usage(identity.clone(), usage.clone())
            .await?;
        let mut model = FivetranImportModel::new(&mut tx);

        for row in rows {
            match model.apply_operation(row.clone()).await {
                Ok(()) => {},
                Err(e) if e.is_pagination_limit() => {
                    self.commit(tx, "fivetran_write_page").await?;

                    tx = self
                        .database
                        .begin_with_usage(identity.clone(), usage.clone())
                        .await?;
                    model = FivetranImportModel::new(&mut tx);

                    model.apply_operation(row).await?;
                },
                Err(e) => anyhow::bail!(e),
            }
        }

        self.commit(tx, "app_fivetran_import").await?;
        Ok(())
    }

    pub async fn fivetran_truncate(
        &self,
        identity: &Identity,
        table_name: TableName,
        delete_before: Option<DateTime<Utc>>,
        delete_type: DeleteType,
        usage: FunctionUsageTracker,
    ) -> anyhow::Result<()> {
        let usage = usage.without_v1_database_ingress();
        let mut done = false;
        while !done {
            let mut tx = self
                .database
                .begin_with_usage(identity.clone(), usage.clone())
                .await?;
            if !TableModel::new(&mut tx).table_exists(TableNamespace::Global, &table_name) {
                // Simply accept the truncate if the table doesn't exist
                return Ok(());
            }
            let mut query: ResolvedQuery<_> = FivetranImportModel::new(&mut tx)
                .synced_query(&table_name, &delete_before)
                .await?;

            loop {
                let res: anyhow::Result<()> = try_anyhow!({
                    match query.next(&mut tx, None).await? {
                        Some(doc) => {
                            FivetranImportModel::new(&mut tx)
                                .truncate_document(doc, delete_type)
                                .await?;
                        },
                        None => {
                            done = true;
                            break;
                        },
                    }
                });
                if let Err(e) = res {
                    if e.is_pagination_limit() {
                        // Need a new transaction: commit what we already have and continue
                        break;
                    } else {
                        anyhow::bail!(e)
                    }
                }
            }

            self.commit(tx, "app_fivetran_truncate").await?;
        }

        Ok(())
    }

    pub async fn get_schema(
        &self,
        namespace: TableNamespace,
        identity: &Identity,
    ) -> anyhow::Result<Option<Arc<DatabaseSchema>>> {
        let mut tx = self.begin(identity.clone()).await?;
        let mut model = SchemaModel::new(&mut tx, namespace);
        Ok(model
            .get_by_state(SchemaState::Active)
            .await?
            .map(|(_id, schema)| schema))
    }

    pub async fn fivetran_create_table(
        &self,
        identity: &Identity,
        table_definition: TableDefinition,
    ) -> anyhow::Result<()> {
        let table_name = table_definition.table_name;

        // Add the indexes to the table.
        let indexes: BTreeMap<IndexName, IndexedFields> = table_definition
            .indexes
            .into_iter()
            .map(|(descriptor, fields)| {
                let index_name = IndexName::new_reserved(table_name.clone(), descriptor)?;
                let index_fields = fields.fields;
                Ok((index_name, index_fields))
            })
            .collect::<anyhow::Result<_>>()?;
        self._add_system_indexes(identity, indexes).await?;

        // Wait for the indexes to be ready.
        loop {
            let mut tx = self.begin(identity.clone()).await?;
            if IndexModel::new(&mut tx)
                .indexes_ready(
                    &FIVETRAN_PRIMARY_KEY_INDEX_DESCRIPTOR,
                    &btreeset! { table_name.clone() },
                )
                .await?
            {
                return Ok(());
            }
            let token = tx.into_token()?;
            self.database
                .subscribe_and_wait_for_invalidation(token)
                .await?;
        }
    }

    pub async fn generate_udf_config(
        &self,
        udf_server_version: Version,
        namespace: TableNamespace,
        identity: &Identity,
    ) -> anyhow::Result<UdfConfig> {
        let mut tx = self.begin(identity.clone()).await?;
        let udf_config = UdfConfigModel::new(&mut tx, namespace).get().await?;

        // All queries subscribe to the UDF config, so changing it causes all
        // queries to be invalidated. We only want to do this when the server version
        // changes, not on every push.
        if let Some(config) = udf_config
            && config.server_version == udf_server_version
        {
            return Ok((**config).clone());
        }

        Ok(UdfConfig {
            server_version: udf_server_version,
            import_phase_rng_seed: self.runtime.rng().random(),
            import_phase_unix_timestamp: self.runtime.unix_timestamp(),
        })
    }

    pub async fn shutdown(&self) -> anyhow::Result<()> {
        self.workers.shutdown().await?;
        self.log_manager_client.shutdown().await?;
        self.runner.shutdown().await?;
        self.database.shutdown().await?;
        self.function_log.shutdown();
        self.usage_event_logger.shutdown().await?;
        tracing::info!("Application shut down");
        Ok(())
    }
}
