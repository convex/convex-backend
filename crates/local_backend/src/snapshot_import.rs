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
        Bytes,
    },
    extract::{
        multipart::MultipartError,
        DefaultBodyLimit,
        FromRef,
        FromRequest,
        Multipart,
        Request,
    },
    response::{
        IntoResponse,
        Response,
    },
};
use chrono::DateTime;
use common::{
    components::ComponentPath,
    http::{
        extract::{
            json_content_type,
            Json,
            MtState,
            Path,
            Query,
        },
        ExtractRequestMetadata,
        HttpResponseError,
    },
    knobs::MAX_IMPORT_UPLOAD_PART_BYTES,
    RequestMetadata,
};
use errors::ErrorMetadata;
use futures::{
    StreamExt,
    TryStreamExt,
};
use futures_async_stream::try_stream_block;
use http::StatusCode;
use keybroker::Identity;
use model::snapshot_imports::{
    types::{
        ImportFormat,
        ImportMode,
        ImportRequestor,
        ImportState,
    },
    SnapshotImportModel,
};
use roles::RequireDeploymentOp;
use serde::{
    de::value::MapDeserializer,
    Deserialize,
    Serialize,
};
use storage::{
    ClientDrivenUploadPartToken,
    ClientDrivenUploadToken,
    MAX_NUM_PARTS,
};
use utoipa::ToSchema;
use utoipa_axum::router::{
    OpenApiRouter,
    UtoipaMethodRouterExt,
};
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
    /// Import job ID.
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
    /// Send the remaining parts, then complete the upload.
    #[schema(title = "Uploading")]
    Uploading,
    /// Keep polling while Convex reads the file and prepares the import plan.
    #[schema(title = "Preparing")]
    Preparing,
    /// Review the `plan` if present, then confirm or cancel the import.
    #[schema(title = "Awaiting confirmation")]
    AwaitingConfirmation {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schema(nullable = false)]
        plan: Option<ImportPlan>,
    },
    /// See `progress` while Convex writes the documents.
    #[schema(title = "Running")]
    Running { progress: ImportProgress },
    /// See `result` for the number of documents written.
    #[schema(title = "Completed")]
    Completed { result: ImportResult },
    /// See `error` for why the import failed, including cancellation or
    /// expiration.
    #[schema(title = "Failed")]
    Failed { error: ImportError },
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

/// Get import
///
/// Poll `state` from `uploading` (for uploads in parts) through `preparing`,
/// `awaiting_confirmation`, and `running`. In `awaiting_confirmation`,
/// `plan`, when present, counts existing documents and planned additions and
/// deletions per table. While `running`, see `progress.message`.
/// Stop polling at `completed` (`result.documentsWritten`) or `failed`
/// (`error.message`). Canceled and expired jobs return `200` with state
/// `failed`. An unknown ID returns `404`.
#[utoipa::path(
    get,
    path = "/imports/{id}",
    tag = "Imports",
    params(("id" = String, Path, description = "Import job ID")),
    responses(
        (status = 200, description = "Current import job state", body = ImportJob),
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
    let id = decode_import_id(&id)?;
    let mut tx = st.application.begin(identity).await?;
    let import = SnapshotImportModel::new(&mut tx).must_get(id).await?;
    let created_at = DateTime::from_timestamp_micros(
        (f64::from(import.creation_time()) * 1_000.).round() as i64,
    )
    .context("Invalid import creation time")?
    .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
    let import = import.into_value();
    let state = match import.state {
        ImportState::Uploading { .. } => ImportJobState::Uploading,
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

/// Confirm import
///
/// Call this in `awaiting_confirmation` after reviewing the import plan.
/// Confirmation starts the import without waiting for it to finish. Keep
/// polling [Get import](/deployment-api/get-import) for the result.
/// Retrying returns `200` if the job is already `running` or `completed`.
/// An `uploading`, `preparing`, or `failed` job returns `409`.
#[utoipa::path(
    post,
    path = "/imports/{id}/confirm",
    tag = "Imports",
    params(("id" = String, Path, description = "Import job ID")),
    responses(
        (status = 200, description = "Import confirmed or already started"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Import job not found"),
        (status = 409, description = "Import job is uploading, preparing, or failed"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn confirm_import_job(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, HttpResponseError> {
    snapshot_import::perform_import(
        &st.application,
        identity,
        request_metadata,
        decode_import_id(&id)?,
    )
    .await?;
    Ok(StatusCode::OK)
}

/// Cancel import
///
/// Cancel an unfinished import. [Get import](/deployment-api/get-import)
/// then reports `failed` with the message `Import canceled`.
/// Documents already added by `append` stay in existing tables, and writes
/// can continue after cancellation. Other modes make imported documents
/// visible only on completion.
/// Canceling an already `failed` job returns `200` and keeps its error.
/// A `completed` job returns `409`.
#[utoipa::path(
    post,
    path = "/imports/{id}/cancel",
    tag = "Imports",
    params(("id" = String, Path, description = "Import job ID")),
    responses(
        (status = 200, description = "Import canceled or already failed"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Import job not found"),
        (status = 409, description = "Import job has completed"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn cancel_import_job(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, HttpResponseError> {
    snapshot_import::cancel_import(
        &st.application,
        identity,
        request_metadata,
        decode_import_id(&id)?,
    )
    .await?;
    Ok(StatusCode::OK)
}

fn decode_import_id(id: &str) -> anyhow::Result<DeveloperDocumentId> {
    DeveloperDocumentId::decode(id).context(ErrorMetadata::not_found(
        "ImportNotFound",
        "Import job not found",
    ))
}

pub fn platform_router<S>() -> OpenApiRouter<S>
where
    LocalAppState: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    OpenApiRouter::new()
        .routes(
            utoipa_axum::routes!(create_import)
                .layer(DefaultBodyLimit::max(*MAX_IMPORT_UPLOAD_PART_BYTES)),
        )
        .routes(utoipa_axum::routes!(upload_import_part))
        .routes(utoipa_axum::routes!(complete_import_upload))
        .routes(utoipa_axum::routes!(get_import))
        .routes(utoipa_axum::routes!(confirm_import_job))
        .routes(utoipa_axum::routes!(cancel_import_job))
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
#[schema(examples(json!({"format": "csv", "tableName": "contacts"})))]
pub struct ImportQueryArgs {
    /// Required for CSV and JSONLines imports. Omit for ZIP imports.
    table_name: Option<String>,
    /// Target component path. Defaults to the root app.
    component_path: Option<String>,
    #[schema(value_type = ImportFormatSchema)]
    format: ImportFormatArg,
    #[serde(default)]
    #[schema(inline)]
    mode: ImportMode,
}

impl ImportQueryArgs {
    fn parse(self) -> anyhow::Result<(ImportFormat, ImportMode, ComponentPath)> {
        Ok((
            parse_format_arg(self.table_name, self.format)?,
            self.mode,
            ComponentPath::deserialize(self.component_path.as_deref())?,
        ))
    }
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

// The public schema lists supported formats while the request parser also
// accepts the legacy JSON array format.
#[expect(dead_code)]
#[derive(ToSchema)]
#[schema(as = ImportFormatArg, rename_all = "camelCase")]
enum ImportFormatSchema {
    Csv,
    JsonLines,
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

#[expect(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "camelCase")]
struct CreateImportForm {
    format: ImportFormatSchema,
    #[schema(inline, nullable = false)]
    mode: Option<ImportMode>,
    /// Required for CSV and JSONLines imports. Omit for ZIP imports.
    #[schema(nullable = false)]
    table_name: Option<String>,
    /// Target component path. Defaults to the root app.
    #[schema(nullable = false)]
    component_path: Option<String>,
    /// Send this field after all import options.
    #[schema(format = Binary)]
    file: String,
}

/// Create import
///
/// Create an import job and get its `importId` to use in the rest of the flow.
/// Upload the file in one request or in parts.
///
/// ## Upload the file
///
/// - **Single request.** Send `multipart/form-data` with the import options as
///   text fields and the `file` field last. The whole request, including the
///   form fields, is limited to 64 MiB by default. The job starts in
///   `preparing`.
/// - **Upload in parts.** For larger files, send the import options as
///   `application/json`. The job starts in `uploading`.
///   1. [Upload each part](/deployment-api/upload-import-part) as raw bytes
///      with `PUT /api/v1/imports/{id}/parts/{number}`. Number the parts
///      consecutively from 1, up to 10,000. Each part can be up to 64 MiB, and
///      every part except the last must be at least 5 MiB. Retrying a part
///      number replaces any bytes already uploaded for that number.
///   2. [Complete the upload](/deployment-api/complete-import-upload) with
///      `POST /api/v1/imports/{id}/complete_upload`. Send the part count
///      (`partCount`) and combined size in bytes (`totalBytes`) as JSON to move
///      the job to `preparing`.
///
/// ## Review and run the import
///
/// 1. Poll [`GET /api/v1/imports/{id}`](/deployment-api/get-import). When the
///    state reaches `awaiting_confirmation`, review the `plan` for the number
///    of documents to add and delete in each table.
/// 2. Use `POST /api/v1/imports/{id}/confirm` to [confirm the
///    import](/deployment-api/confirm-import-job) and move it to `running`.
///    Keep polling until the job reaches `completed` or `failed`.
///
/// To abandon the job, [cancel it](/deployment-api/cancel-import-job) with
/// `POST /api/v1/imports/{id}/cancel`. A canceled job reports `failed`.
/// By default, a job older than 7 days fails if it is still uploading,
/// awaiting confirmation, or about to begin preparation or execution.
///
/// ## Import options
///
/// Set the required `format` field to match your file.
///
/// - `csv` for a single table from a CSV file with a header.
/// - `jsonLines` for a single table from a file with one JSON object per line.
/// - `zip` for a Convex backup or export ZIP, which can include multiple tables
///   and files.
///
/// See the Data Import guide for [single-table file
/// formats](/database/import-export/import#single-table-import) and [backup ZIP
/// files](/database/import-export/import#restore-data-from-a-backup-zip-file).
///
/// Set `tableName` for `csv` and `jsonLines`. Omit it for `zip`, which
/// supplies the table names. Set `componentPath` to target a component.
/// Omit it to import into the root app.
///
/// Use `mode` to choose how the import handles existing data.
///
/// - `requireEmpty` (default) fails if a target table already contains
///   documents.
/// - `append` adds documents to the target tables and keeps existing documents.
/// - `replace` replaces the contents of the target tables.
/// - `replaceAll` replaces the contents of the target tables and removes
///   documents from all other user tables in the deployment.
#[utoipa::path(
    post,
    path = "/imports",
    tag = "Imports",
    request_body(content(
        (inline(ImportQueryArgs) = "application/json"),
        (inline(CreateImportForm) = "multipart/form-data"),
    )),
    responses(
        (status = 200, description = "Import job created", body = inline(ImportFinishUploadResponse)),
        (status = 400, description = "Invalid request body or import options, or multipart body exceeds the upload limit (`ImportRequestTooLarge`)"),
        (status = 403, description = "Permission denied"),
        (status = 413, description = "Request body exceeds the gateway upload limit"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn create_import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    request: Request,
) -> Result<Response, HttpResponseError> {
    let id = if json_content_type(request.headers()) {
        identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;
        let Json(args) = Json::<ImportQueryArgs>::from_request(request, &()).await?;
        let (format, mode, component_path) = args.parse()?;
        snapshot_import::start_upload(
            &st.application,
            identity,
            request_metadata,
            format,
            mode,
            component_path,
        )
        .await?
    } else {
        let multipart = match Multipart::from_request(request, &()).await {
            Ok(multipart) => multipart,
            Err(rejection) => return Ok(rejection.into_response()),
        };
        create_multipart_import(&st, identity, request_metadata, multipart).await?
    };
    Ok(Json(ImportFinishUploadResponse {
        import_id: id.encode(),
    })
    .into_response())
}

async fn create_multipart_import(
    st: &LocalAppState,
    identity: Identity,
    request_metadata: RequestMetadata,
    mut multipart: Multipart,
) -> anyhow::Result<DeveloperDocumentId> {
    identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;

    let mut import = None;
    let parsed_options = &mut import;
    let stream = try_stream_block! {
        let mut fields = Vec::new();
        let mut file = loop {
            let field = multipart
                .next_field()
                .await
                .map_err(import_multipart_error)?
                .context(ErrorMetadata::bad_request(
                    "ImportFileMissing",
                    "The multipart form must include a `file` field.",
                ))?;
            match field.name() {
                Some("file") => break field,
                Some(name @ ("format" | "mode" | "tableName" | "componentPath")) => {
                    let name = name.to_owned();
                    let text = field.text().await.map_err(import_multipart_error)?;
                    fields.push((name, serde_json::Value::String(text)));
                },
                _ => {},
            }
        };
        let args = ImportQueryArgs::deserialize(MapDeserializer::new(fields.into_iter()))
            .map_err(|error| {
                ErrorMetadata::bad_request("InvalidImportOptions", error.to_string())
            })?;
        *parsed_options = Some(args.parse()?);

        while let Some(chunk) = file.chunk().await.map_err(import_multipart_error)? {
            yield chunk;
        }
        drop(file);
        // A stream error prevents storage from completing the upload.
        let next_field = multipart.next_field().await.map_err(import_multipart_error)?;
        anyhow::ensure!(
            next_field.is_none(),
            ErrorMetadata::bad_request("ImportFileNotLast", "The `file` field must be last.")
        );
    }
    .boxed();
    let object_key = st.application.upload_snapshot_import(stream).await?;
    let (format, mode, component_path) = import.context("Import options were not parsed")?;
    snapshot_import::start_stored_import(
        &st.application,
        identity,
        request_metadata,
        format,
        mode,
        component_path,
        object_key,
        ImportRequestor::SnapshotImport,
    )
    .await
}

#[expect(dead_code)]
#[derive(ToSchema)]
#[schema(format = Binary)]
struct ImportPartBody(String);

/// Upload import part
///
/// Send one chunk of the import file as raw bytes (`application/octet-stream`).
/// Number the parts consecutively from 1 in file order, up to 10,000. You can
/// send different part numbers in any order or in parallel. Each part can be
/// up to 64 MiB, and every part except the last must be at least 5 MiB.
///
/// If a part upload fails or times out, retry with the same part number and
/// bytes. Uploading a part number again replaces any bytes already uploaded
/// for that number.
///
/// Once the upload is complete, further part uploads return `409 Conflict`.
#[utoipa::path(
    put,
    path = "/imports/{id}/parts/{number}",
    tag = "Imports",
    params(
        ("id" = String, Path, description = "Import job ID"),
        ("number" = u16, Path, description = "Part number", minimum = 1, maximum = 10000),
    ),
    request_body(content = inline(ImportPartBody), content_type = "application/octet-stream", description = "Raw part bytes, up to 64 MiB"),
    responses(
        (status = 200, description = "Part stored"),
        (status = 400, description = "Invalid part number, unreadable or oversized part"),
        (status = 403, description = "Permission denied"),
        (status = 404, description = "Import job not found"),
        (status = 409, description = "Import job is not uploading"),
        (status = 413, description = "Request body exceeds the gateway upload limit"),
    ),
    security(
        ("Deploy Key" = []),
        ("OAuth Team Token" = []),
        ("Team Token" = []),
        ("OAuth Project Token" = []),
    ),
)]
pub async fn upload_import_part(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Path((id, part_number)): Path<(String, u16)>,
    body: Body,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;
    if !(1..=MAX_NUM_PARTS).contains(&usize::from(part_number)) {
        return Err(anyhow::Error::from(ErrorMetadata::bad_request(
            "InvalidImportPartNumber",
            format!("Part number must be between 1 and {MAX_NUM_PARTS}."),
        ))
        .into());
    }
    let id = decode_import_id(&id)?;
    let bytes = read_import_part(body).await?;
    snapshot_import::upload_part(&st.application, identity, id, part_number, bytes).await?;
    Ok(StatusCode::OK)
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
#[schema(examples(json!({"partCount": 1, "totalBytes": 1024})))]
struct CompleteImportUploadArgs {
    #[schema(minimum = 1, maximum = 10000)]
    part_count: u16,
    /// Combined size of all parts in bytes.
    total_bytes: u64,
}

/// Complete import upload
///
/// Complete the upload to start preparing the import.
/// Upload exactly parts 1 through `partCount` before completing. Each part
/// may be up to 64 MiB, and every part except the last must be at least 5 MiB.
#[utoipa::path(
    post,
    path = "/imports/{id}/complete_upload",
    tag = "Imports",
    params(("id" = String, Path, description = "Import job ID")),
    request_body(content = inline(CompleteImportUploadArgs)),
    responses(
        (status = 200, description = "Upload completed or job already left the uploading state"),
        (status = 400, description = "Invalid request body, part count, or uploaded parts"),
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
pub async fn complete_import_upload(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    Path(id): Path<String>,
    request: Request,
) -> Result<impl IntoResponse, HttpResponseError> {
    identity.require_operation(keybroker::DeploymentOp::ImportBackups)?;
    let id = decode_import_id(&id)?;
    let Json(args) = Json::<CompleteImportUploadArgs>::from_request(request, &()).await?;
    snapshot_import::complete_upload(
        &st.application,
        identity,
        id,
        args.part_count,
        args.total_bytes,
    )
    .await?;
    Ok(StatusCode::OK)
}

fn import_multipart_error(error: MultipartError) -> anyhow::Error {
    let metadata = if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ErrorMetadata::bad_request(
            "ImportRequestTooLarge",
            format!(
                "Import requests must be at most {} bytes.",
                *MAX_IMPORT_UPLOAD_PART_BYTES,
            ),
        )
    } else {
        ErrorMetadata::bad_request("InvalidImportForm", error.body_text())
    };
    anyhow::Error::from(error).context(metadata)
}

pub async fn import(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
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
        request_metadata,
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
    let body_bytes = read_import_part(body_stream).await?;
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

async fn read_import_part(body: Body) -> anyhow::Result<Bytes> {
    to_bytes(body, *MAX_IMPORT_UPLOAD_PART_BYTES)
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
        })
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportFinishUploadResponse {
    /// Import job ID.
    pub import_id: String,
}

pub async fn import_finish_upload(
    MtState(st): MtState<LocalAppState>,
    ExtractIdentity(identity): ExtractIdentity,
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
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
            request_metadata,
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
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(PerformImportArgs { import_id }): Json<PerformImportArgs>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let import_id = DeveloperDocumentId::decode(&import_id).context(ErrorMetadata::bad_request(
        "InvalidImport",
        format!("invalid import id {import_id}"),
    ))?;
    snapshot_import::perform_import(&st.application, identity, request_metadata, import_id).await?;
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
    ExtractRequestMetadata(request_metadata): ExtractRequestMetadata,
    Json(CancelImportArgs { import_id }): Json<CancelImportArgs>,
) -> Result<impl IntoResponse, HttpResponseError> {
    let import_id = DeveloperDocumentId::decode(&import_id).context(ErrorMetadata::bad_request(
        "InvalidImport",
        format!("invalid import id {import_id}"),
    ))?;
    snapshot_import::cancel_import(&st.application, identity, request_metadata, import_id).await?;
    Ok(())
}
