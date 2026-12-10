use std::str::FromStr;

use anyhow::Context;
use application::snapshot_import::{
    self,
    do_import,
};
use axum::{
    body::{
        to_bytes,
        Body,
    },
    extract::FromRef,
    response::IntoResponse,
};
use chrono::DateTime;
use common::{
    components::ComponentPath,
    http::{
        extract::{
            Json,
            MtState,
            Path,
            Query,
        },
        HttpResponseError,
    },
    knobs::MAX_IMPORT_UPLOAD_PART_BYTES,
};
use errors::ErrorMetadata;
use futures::{
    StreamExt,
    TryStreamExt,
};
use model::snapshot_imports::{
    types::{
        ImportFormat,
        ImportMode,
        ImportState,
    },
    SnapshotImportModel,
};
use roles::RequireDeploymentOp;
use serde::{
    Deserialize,
    Serialize,
};
use storage::{
    ClientDrivenUploadPartToken,
    ClientDrivenUploadToken,
};
use utoipa::ToSchema;
use utoipa_axum::router::OpenApiRouter;
use value::{
    id_v6::DeveloperDocumentId,
    TableName,
};

use crate::{
    authentication::ExtractIdentity,
    LocalAppState,
};

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
struct ImportJob {
    import_id: String,
    #[schema(format = DateTime)]
    created_at: String,
    #[serde(flatten)]
    state: ImportJobState,
}

#[derive(Serialize, ToSchema)]
struct ImportPlan {
    tables: Vec<ImportPlanTable>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
struct ImportPlanTable {
    /// Null for the root app.
    #[schema(required = true)]
    component_path: Option<String>,
    table_name: String,
    existing_documents: i64,
    documents_to_add: i64,
    documents_to_delete: i64,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "snake_case", tag = "state")]
enum ImportJobState {
    Preparing,
    AwaitingConfirmation {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schema(nullable = false)]
        plan: Option<ImportPlan>,
    },
    Running {
        progress: ImportProgress,
    },
    Completed {
        result: ImportResult,
    },
    Failed {
        error: ImportError,
    },
}

#[derive(Serialize, ToSchema)]
struct ImportProgress {
    /// Human-readable import progress.
    message: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
struct ImportResult {
    documents_written: i64,
}

#[derive(Serialize, ToSchema)]
struct ImportError {
    message: String,
}

/// Get an import job
#[utoipa::path(
    get,
    path = "/imports/{id}",
    tag = "Imports",
    params(("id" = String, Path, description = "Import job ID")),
    responses(
        (status = 200, body = ImportJob),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Import job not found"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn get_import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ViewBackups)?;
    let id = DeveloperDocumentId::decode(&id).context(ErrorMetadata::not_found(
        "ImportNotFound",
        "Import job not found",
    ))?;
    let mut tx = st.application.begin(identity).await?;
    let import = SnapshotImportModel::new(&mut tx).must_get(id).await?;
    let created_at = DateTime::from_timestamp_micros(
        (f64::from(import.creation_time()) * 1_000.).round() as i64,
    )
    .context("Invalid import creation time")?
    .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
    let import = import.into_value();
    let state = match import.state {
        ImportState::Uploaded => ImportJobState::Preparing,
        ImportState::WaitingForConfirmation { .. } => ImportJobState::AwaitingConfirmation {
            plan: import.checkpoints.map(|checkpoints| ImportPlan {
                tables: checkpoints
                    .into_iter()
                    .map(|checkpoint| ImportPlanTable {
                        component_path: checkpoint.component_path.serialize(),
                        table_name: checkpoint.display_table_name.to_string(),
                        existing_documents: checkpoint.existing_rows_in_table,
                        documents_to_add: checkpoint.total_num_rows_to_write,
                        documents_to_delete: checkpoint.existing_rows_to_delete,
                    })
                    .collect(),
            }),
        },
        ImportState::InProgress {
            progress_message, ..
        } => ImportJobState::Running {
            progress: ImportProgress {
                message: progress_message,
            },
        },
        ImportState::Completed {
            num_rows_written, ..
        } => ImportJobState::Completed {
            result: ImportResult {
                documents_written: num_rows_written,
            },
        },
        ImportState::Failed(message) => ImportJobState::Failed {
            error: ImportError { message },
        },
    };
    Ok(Json(ImportJob {
        import_id: id.encode(),
        created_at,
        state,
    }))
}

pub fn platform_router<S>() -> OpenApiRouter<S>
where
    LocalAppState: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    OpenApiRouter::new().routes(utoipa_axum::routes!(get_import))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportQueryArgs {
    table_name: Option<String>,
    component_path: Option<String>,
    format: ImportFormatArg,
    #[serde(default)]
    mode: ImportMode,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportUploadPartArgs {
    upload_token: String,
    part_number: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFinishUploadArgs {
    import: ImportQueryArgs,

    upload_token: String,
    part_tokens: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
enum ImportFormatArg {
    Csv,
    JsonLines,
    JsonArray,
    Zip,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportResponse {
    num_written: u64,
}

fn parse_format_arg(
    table_name: Option<String>,
    format: ImportFormatArg,
) -> anyhow::Result<ImportFormat> {
    let table_name = table_name
        .map(|table_name| {
            TableName::from_str(&table_name).map_err(|e| {
                ErrorMetadata::bad_request(
                    "ImportInvalidName",
                    format!("invalid table name {table_name}: {e}"),
                )
            })
        })
        .transpose()?;
    let inner_format = match format {
        ImportFormatArg::Zip => {
            if table_name.is_some() {
                anyhow::bail!(ErrorMetadata::bad_request(
                    "InvalidName",
                    "ZIP import cannot have table name",
                ));
            }
            ImportFormat::Zip
        },
        ImportFormatArg::Csv => ImportFormat::Csv(table_name.context(
            ErrorMetadata::bad_request("InvalidName", "CSV import requires table name"),
        )?),
        ImportFormatArg::JsonArray => ImportFormat::JsonArray(table_name.context(
            ErrorMetadata::bad_request("InvalidName", "JSON import requires table name"),
        )?),
        ImportFormatArg::JsonLines => ImportFormat::JsonLines(table_name.context(
            ErrorMetadata::bad_request("InvalidName", "JSONL import requires table name"),
        )?),
    };
    Ok(inner_format)
}

pub async fn import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Query(ImportQueryArgs {
        table_name,
        component_path,
        format,
        mode,
    }): Query<ImportQueryArgs>,
    stream: Body,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;
    let format = parse_format_arg(table_name, format)?;
    let component_path = ComponentPath::deserialize(component_path.as_deref())?;
    let body_stream = stream
        .into_data_stream()
        .map_err(anyhow::Error::from)
        .boxed();
    let num_written = do_import(
        &st.application,
        identity,
        format,
        mode,
        component_path,
        body_stream,
    )
    .await?;
    Ok(Json(ImportResponse { num_written }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartUploadResponse {
    pub upload_token: String,
}

pub async fn import_start_upload(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
) -> Result<impl IntoResponse, HttpResponseError> {
    let token = st
        .application
        .start_upload_for_snapshot_import(identity)
        .await?;
    Ok(Json(StartUploadResponse {
        upload_token: token.0,
    }))
}

pub async fn import_upload_part(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Query(ImportUploadPartArgs {
        upload_token,
        part_number,
    }): Query<ImportUploadPartArgs>,
    body_stream: Body,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;
    let body_bytes = to_bytes(body_stream, *MAX_IMPORT_UPLOAD_PART_BYTES)
        .await
        .map_err(|error| {
            let error = anyhow::Error::from(error);
            let metadata = if error.root_cause().is::<http_body_util::LengthLimitError>() {
                ErrorMetadata::bad_request(
                    "ImportPartTooLarge",
                    format!(
                        "Import upload parts must be at most {} bytes.",
                        *MAX_IMPORT_UPLOAD_PART_BYTES,
                    ),
                )
            } else {
                ErrorMetadata::bad_request("ImportFailed", "failed to read request body")
            };
            error.context(metadata)
        })?;
    let token = st
        .application
        .upload_part_for_snapshot_import(
            identity,
            ClientDrivenUploadToken(upload_token),
            part_number,
            body_bytes,
        )
        .await?;
    Ok(Json(token.0))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFinishUploadResponse {
    pub import_id: String,
}

pub async fn import_finish_upload(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Json(ImportFinishUploadArgs {
        import:
            ImportQueryArgs {
                table_name,
                component_path,
                format,
                mode,
            },
        upload_token,
        part_tokens,
    }): Json<ImportFinishUploadArgs>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let format = parse_format_arg(table_name, format)?;
    let component_path = ComponentPath::deserialize(component_path.as_deref())?;
    let import_id = st
        .application
        .import_finish_upload(
            identity,
            format,
            mode,
            component_path,
            ClientDrivenUploadToken(upload_token),
            part_tokens
                .into_iter()
                .map(ClientDrivenUploadPartToken)
                .collect(),
        )
        .await?;
    Ok(Json(ImportFinishUploadResponse {
        import_id: import_id.encode(),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformImportArgs {
    pub import_id: String,
}

pub async fn perform_import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Json(PerformImportArgs { import_id }): Json<PerformImportArgs>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let import_id = DeveloperDocumentId::decode(&import_id).context(ErrorMetadata::bad_request(
        "InvalidImport",
        format!("invalid import id {import_id}"),
    ))?;
    snapshot_import::perform_import(&st.application, identity, import_id).await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelImportArgs {
    pub import_id: String,
}

pub async fn cancel_import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Json(CancelImportArgs { import_id }): Json<CancelImportArgs>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let import_id = DeveloperDocumentId::decode(&import_id).context(ErrorMetadata::bad_request(
        "InvalidImport",
        format!("invalid import id {import_id}"),
    ))?;
    snapshot_import::cancel_import(&st.application, identity, import_id).await?;
    Ok(())
}
