//! The export's commit point: one S3 object that names every table's current
//! Iceberg metadata file and the sync cursor. Writing it with a conditional
//! PUT commits a page's data and cursor together. Glue mirrors the committed
//! state for query engines; a mirror interrupted by a crash is finished by
//! the next page.

use std::collections::{
    BTreeMap,
    HashMap,
};

use anyhow::{
    bail,
    ensure,
    Context,
    Result,
};
use aws_credential_types::Credentials;
use aws_sdk_glue::types::{
    Column,
    DatabaseInput,
    StorageDescriptor,
    Table,
    TableInput,
};
use aws_sdk_s3::{
    config::{
        http::HttpResponse,
        BehaviorVersion,
        Region,
    },
    error::{
        ProvideErrorMetadata,
        SdkError,
    },
    operation::get_object::GetObjectOutput,
    primitives::ByteStream,
};
use common::{
    knobs::S3_EXPORT_GLUE_CONCURRENCY,
    runtime::UnixTimestamp,
};
use errors::ErrorMetadata;
use futures::{
    stream,
    StreamExt,
    TryStreamExt,
};
use iceberg::spec::{
    PrimitiveType,
    Schema,
    SchemaRef,
    TableMetadata,
    Type,
};
use keybroker::RandomEncryptor;
use pb::managed_export as pb_state;
use prost::Message;

use crate::iceberg::{
    columns::{
        DELETED_COLUMN,
        ID_COLUMN,
        TS_COLUMN,
    },
    current_view_name,
    folded_name,
    Coverage,
    CurrentTable,
    S3Destination,
    TableState,
};

const EXPORT_ID_PARAMETER: &str = "convex.export-id";
const PAGE_PARAMETER: &str = "convex.page";
// experimental prototype: athena materialized view
const VIEW_LOG_PARAMETER: &str = "convex.view.log-metadata";
// experimental prototype: athena materialized view
const VIEW_READS_PARAMETER: &str = "convex.view.reads";
/// An export of 10,000 tables lists 30,000 names: each change log, its
/// current-state table and its view. The rest is room for the customer's own
/// tables.
const MAX_LISTED_TABLES: usize = 40_000;

/// Largest size for an object that Porter can read whole from the bucket.
/// This is to prevent a malicious bucket owner from replacing the object with
/// an object of any size and OOMing Porter, which every deployment shares.
/// The state and a table's metadata are a few KB per table.
const MAX_OBJECT_BYTES: i64 = 16 * (1 << 20); // 16 MiB

/// One export's progress, sealed at `<root>/_convex/exports/<export id>/state`
/// in the customer's bucket. The export ID is in the key, so a recreated
/// export starts empty instead of reading the old export's state.
#[derive(Clone, Debug, PartialEq)]
pub struct ExportState {
    /// Number of pages committed by this export.
    pub page: u64,
    /// Base64 `SyncCursor` after page `page`. `None` before the first page.
    pub cursor: Option<String>,
    /// Every table ever created, live and retired, by Glue name.
    pub tables: BTreeMap<String, TableState>,
}

impl ExportState {
    /// A state with no pages.
    pub fn fresh() -> Self {
        Self {
            page: 0,
            cursor: None,
            tables: BTreeMap::new(),
        }
    }

    /// The number of the page after `page`. Since `page` is customer-writable,
    /// a malicious actor could cause an overflow. We check against the
    /// overflow here.
    pub fn next_page(&self) -> Result<u64> {
        self.page
            .checked_add(1)
            .context("The export state's page counter overflowed")
    }

    /// The state after one more committed page.
    pub fn next(&self, cursor: String, tables: BTreeMap<String, TableState>) -> Result<Self> {
        Ok(Self {
            page: self.next_page()?,
            cursor: Some(cursor),
            tables,
        })
    }

    /// The Glue writes that make `listed`, the tables Glue holds now, match
    /// this state.
    ///
    /// A table that already points at its metadata file, or that a later
    /// page of this export published, is left alone. A slow mirror then
    /// cannot move Glue backward. Tables a Convex export wrote that the state
    /// does not list are dropped, unless this page of this export or a later
    /// one published them.
    ///
    /// With `views`, each change log also gets a view of its live documents
    /// under [`current_view_name`]. The view records the [`ViewSource`] it
    /// was built from, and the plan rewrites a view whose record differs from
    /// the state's.
    ///
    /// A publish can stop between any two writes, and the view reads
    /// whatever metadata files Glue points at then. The order of a table's
    /// steps keeps the view correct at every point:
    /// - The view is written after the tables it reads. A view whose
    ///   `through_ts` is older than the current-state table it reads gets some
    ///   revisions from both, and takes the log's copy; a newer one would skip
    ///   revisions.
    /// - A view that reads a current-state table the plan drops first goes back
    ///   to the whole log, before the log moves. That table folded the log a
    ///   truncate replaced: read with the new log, it shows documents the
    ///   truncate removed, and once dropped it fails every query.
    fn glue_plan(
        &self,
        export_id: &str,
        views: bool,
        mut listed: BTreeMap<String, Table>,
    ) -> Result<GluePlan> {
        let mut planned = Vec::new();
        for (name, table) in &self.tables {
            let log = self.glue_write(export_id, name, listed.remove(name), &table.metadata)?;
            let folded = match &table.current {
                Some(current) => {
                    let name = folded_name(name);
                    let glue = listed.remove(&name);
                    self.glue_write(export_id, &name, glue, &current.metadata)?
                },
                None => None,
            };
            let source = ViewSource::of(table);
            let view = listed.remove(&current_view_name(name));
            let view = (views && self.view_is_behind(export_id, view, &source)).then_some(source);
            planned.push((name, log, folded, view));
        }
        let drops: Vec<String> = listed
            .into_iter()
            .filter(|(_, glue)| {
                glue.parameters().is_some_and(|parameters| {
                    parameters.contains_key(EXPORT_ID_PARAMETER)
                        && self.glue_is_stale(published_page(export_id, parameters))
                })
            })
            .map(|(name, _)| name)
            .collect();
        let mut tables = BTreeMap::new();
        for (name, log, folded, view) in planned {
            let mut steps: Vec<_> = log
                .map(GlueStep::Log)
                .into_iter()
                .chain(folded.map(GlueStep::Folded))
                .collect();
            match view {
                Some(source) if drops.contains(&folded_name(name)) => {
                    steps.insert(0, GlueStep::ViewBeforeDrop(source));
                },
                Some(source) => steps.push(GlueStep::View(source)),
                None => {},
            }
            if !steps.is_empty() {
                tables.insert(name.clone(), steps);
            }
        }
        Ok(GluePlan { tables, drops })
    }

    fn glue_write(
        &self,
        export_id: &str,
        name: &str,
        listed: Option<Table>,
        metadata_location: &str,
    ) -> Result<Option<GlueWrite>> {
        let Some(listed) = listed else {
            return Ok(Some(GlueWrite {
                metadata_location: metadata_location.to_owned(),
                kind: GlueWriteKind::Create,
            }));
        };
        let parameters = listed.parameters.unwrap_or_default();
        // A table no Convex export wrote is the customer's, even when its
        // name matches ours.
        ensure!(
            parameters.contains_key(EXPORT_ID_PARAMETER),
            ErrorMetadata::bad_request(
                "S3ExportForeignTable",
                format!(
                    "Glue table {name} wasn't created by Convex, but the export needs its name. \
                     Delete it and the export will pick back up on its own."
                ),
            )
        );
        let previous_metadata_location = parameters.get("metadata_location").cloned();
        if previous_metadata_location.as_deref() == Some(metadata_location)
            || !self.glue_may_be_behind(published_page(export_id, &parameters))
        {
            return Ok(None);
        }
        Ok(Some(GlueWrite {
            metadata_location: metadata_location.to_owned(),
            kind: GlueWriteKind::Update {
                previous_metadata_location,
                version_id: listed.version_id,
            },
        }))
    }

    // experimental prototype: athena materialized view
    fn view_is_behind(&self, export_id: &str, view: Option<Table>, source: &ViewSource) -> bool {
        let Some(view) = view else {
            return true;
        };
        let parameters = view.parameters.unwrap_or_default();
        // The customer's own table or view under the view's name stays as it
        // is, and the table gets no view.
        if !parameters.contains_key(EXPORT_ID_PARAMETER) {
            return false;
        }
        !source.is_recorded_in(&parameters)
            && self.glue_may_be_behind(published_page(export_id, &parameters))
    }

    fn glue_may_be_behind(&self, published_page: Option<u64>) -> bool {
        published_page.is_none_or(|page| page <= self.page)
    }

    fn glue_is_stale(&self, published_page: Option<u64>) -> bool {
        published_page.is_none_or(|page| page < self.page)
    }
}

fn published_page(export_id: &str, parameters: &HashMap<String, String>) -> Option<u64> {
    if parameters.get(EXPORT_ID_PARAMETER).map(String::as_str) != Some(export_id) {
        return None;
    }
    parameters.get(PAGE_PARAMETER)?.parse().ok()
}

#[derive(Debug, PartialEq)]
struct GluePlan {
    tables: BTreeMap<String, Vec<GlueStep>>,
    drops: Vec<String>,
}

#[derive(Debug, PartialEq)]
enum GlueStep {
    Log(GlueWrite),
    Folded(GlueWrite),
    // experimental prototype: athena materialized view
    View(ViewSource),
    // experimental prototype: athena materialized view
    ViewBeforeDrop(ViewSource),
}

// experimental prototype: athena materialized view
#[derive(Clone, Debug, PartialEq)]
struct ViewSource {
    /// The change log's metadata file. Its schema gives the view's columns.
    log_metadata: String,
    reads: ViewReads,
}

// experimental prototype: athena materialized view
#[derive(Clone, Copy, Debug, PartialEq)]
enum ViewReads {
    Log,
    Folded(Coverage),
}

// experimental prototype: athena materialized view
impl ViewSource {
    fn of(table: &TableState) -> Self {
        let reads = match table.current.as_ref().and_then(|current| current.covers) {
            Some(covers) => ViewReads::Folded(covers),
            None => ViewReads::Log,
        };
        Self {
            log_metadata: table.metadata.clone(),
            reads,
        }
    }

    /// The Glue parameters that record this source on the view.
    fn parameters(&self) -> [(&'static str, String); 2] {
        let reads = match self.reads {
            ViewReads::Log => "log".to_owned(),
            ViewReads::Folded(covers) => format!(
                "folded through_ts={} last_column_id={}",
                covers.through_ts, covers.last_column_id
            ),
        };
        [
            (VIEW_LOG_PARAMETER, self.log_metadata.clone()),
            (VIEW_READS_PARAMETER, reads),
        ]
    }

    fn is_recorded_in(&self, parameters: &HashMap<String, String>) -> bool {
        self.parameters()
            .iter()
            .all(|(key, value)| parameters.get(*key) == Some(value))
    }
}

#[derive(Debug, PartialEq)]
struct GlueWrite {
    metadata_location: String,
    kind: GlueWriteKind,
}

#[derive(Debug, PartialEq)]
enum GlueWriteKind {
    Create,
    Update {
        previous_metadata_location: Option<String>,
        version_id: Option<String>,
    },
}

impl TryFrom<ExportState> for pb_state::ExportState {
    type Error = anyhow::Error;

    fn try_from(state: ExportState) -> Result<Self> {
        Ok(Self {
            page: state.page,
            cursor: state.cursor,
            tables: state
                .tables
                .into_iter()
                .map(|(name, table)| Ok((name, table.try_into()?)))
                .collect::<Result<_>>()?,
        })
    }
}

impl TryFrom<pb_state::ExportState> for ExportState {
    type Error = anyhow::Error;

    fn try_from(state: pb_state::ExportState) -> Result<Self> {
        Ok(Self {
            page: state.page,
            cursor: state.cursor,
            tables: state
                .tables
                .into_iter()
                .map(|(name, table)| (name, table.into()))
                .collect(),
        })
    }
}

impl TryFrom<TableState> for pb_state::TableState {
    type Error = anyhow::Error;

    fn try_from(table: TableState) -> Result<Self> {
        Ok(Self {
            component: table.component,
            table: table.table,
            tablet: table.tablet,
            metadata: table.metadata,
            retired: table.retired,
            current: table.current.map(TryInto::try_into).transpose()?,
        })
    }
}

impl From<pb_state::TableState> for TableState {
    fn from(table: pb_state::TableState) -> Self {
        Self {
            component: table.component,
            table: table.table,
            tablet: table.tablet,
            metadata: table.metadata,
            retired: table.retired,
            current: table.current.map(Into::into),
        }
    }
}

impl TryFrom<CurrentTable> for pb_state::CurrentTable {
    type Error = anyhow::Error;

    fn try_from(current: CurrentTable) -> Result<Self> {
        Ok(Self {
            metadata: current.metadata,
            log_metadata: current.log_metadata,
            folded_at_ms: current.folded_at.as_ms_since_epoch()?,
            covers: current.covers.map(Into::into),
        })
    }
}

impl From<pb_state::CurrentTable> for CurrentTable {
    fn from(current: pb_state::CurrentTable) -> Self {
        Self {
            metadata: current.metadata,
            log_metadata: current.log_metadata,
            folded_at: UnixTimestamp::from_millis(current.folded_at_ms),
            covers: current.covers.map(Into::into),
        }
    }
}

impl From<Coverage> for pb_state::Coverage {
    fn from(covers: Coverage) -> Self {
        Self {
            through_ts: covers.through_ts,
            last_column_id: covers.last_column_id,
        }
    }
}

impl From<pb_state::Coverage> for Coverage {
    fn from(covers: pb_state::Coverage) -> Self {
        Self {
            through_ts: covers.through_ts,
            last_column_id: covers.last_column_id,
        }
    }
}

/// The state object in S3 and its Glue mirror, in the destination's account
/// and region with the destination's credentials.
pub struct ExportStore {
    s3: aws_sdk_s3::Client,
    glue: aws_sdk_glue::Client,
    bucket: String,
    key: String,
    database: String,
    /// Stamped on every Glue table so `publish` can tell our tables from a
    /// deleted export's.
    export_id: String,
    // experimental prototype: athena materialized view
    pub current_views: bool,
}

impl ExportStore {
    pub fn new(
        destination: &S3Destination,
        key: String,
        database: String,
        export_id: String,
    ) -> Self {
        let credentials = Credentials::new(
            destination.access_key_id.clone(),
            destination.secret_access_key.clone(),
            destination.session_token.clone(),
            None,
            "convex-export",
        );
        let mut s3 = aws_sdk_s3::Config::builder()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new(destination.region.clone()))
            .credentials_provider(credentials.clone());
        let mut glue = aws_sdk_glue::Config::builder()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new(destination.region.clone()))
            .credentials_provider(credentials);
        // Glue exists only in AWS, so a custom endpoint is a local mock
        // serving both S3 and Glue.
        if let Some(endpoint) = &destination.endpoint_url {
            s3 = s3.endpoint_url(endpoint).force_path_style(true);
            glue = glue.endpoint_url(endpoint);
        }
        Self {
            s3: aws_sdk_s3::Client::from_conf(s3.build()),
            glue: aws_sdk_glue::Client::from_conf(glue.build()),
            bucket: destination.bucket.clone(),
            key,
            database,
            export_id,
            current_views: false,
        }
    }

    /// Returns the state and its ETag, or `None` when no page has committed.
    /// The customer can write this object, so only bytes `encryptor` opens
    /// get parsed.
    #[fastrace::trace]
    pub async fn read(&self, encryptor: &RandomEncryptor) -> Result<Option<(ExportState, String)>> {
        let output = match self
            .s3
            .get_object()
            .bucket(&self.bucket)
            .key(&self.key)
            .send()
            .await
        {
            Ok(output) => output,
            Err(error) if error.as_service_error().is_some_and(|e| e.is_no_such_key()) => {
                return Ok(None);
            },
            Err(error) => return Err(aws_error(error, "read the export state")),
        };
        let etag = output.e_tag.clone().context("Export state has no ETag")?;
        let bytes = collect_bounded(output, "the export state").await?;
        let state = unseal_state(encryptor, &self.key, bytes)?;
        Ok(Some((state, etag)))
    }

    /// Replaces the state only if it still has `etag`, or creates it only if
    /// it does not exist when `etag` is `None`. Another writer's commit fails
    /// this with a conflict error. Returns the new state's ETag, for the next
    /// commit.
    #[fastrace::trace]
    pub async fn commit(
        &self,
        state: &ExportState,
        etag: Option<&str>,
        encryptor: &RandomEncryptor,
    ) -> Result<String> {
        let message = pb_state::ExportState::try_from(state.clone())?;
        let bytes = encryptor.encrypt_bytes(self.key.as_bytes(), message.encode_to_vec());
        let put = self
            .s3
            .put_object()
            .bucket(&self.bucket)
            .key(&self.key)
            .content_type("application/octet-stream")
            .body(ByteStream::from(bytes));
        let put = match etag {
            Some(etag) => put.if_match(etag),
            None => put.if_none_match("*"),
        };
        match put.send().await {
            Ok(output) => output
                .e_tag
                .context("S3 returned no ETag for the export state"),
            // S3 answers 412 to a failed precondition and 409 when a
            // concurrent write wins.
            Err(SdkError::ServiceError(error))
                if matches!(error.raw().status().as_u16(), 409 | 412) =>
            {
                bail!(ErrorMetadata::conflict(
                    "ExportStateConflict",
                    "Another writer changed the export state",
                ))
            },
            Err(error) => Err(aws_error(error, "write the export state")),
        }
    }

    /// Makes Glue match `state`, as [`ExportState::glue_plan`] describes.
    /// Requires one writer per database.
    ///
    /// `schemas` holds the schemas of the tables this page's writer changed,
    /// by metadata file. It is empty for the mirror that finishes a crashed
    /// page, which runs before the writer exists; a table absent from it has
    /// its metadata file read from S3.
    #[fastrace::trace]
    pub async fn publish(
        &self,
        state: &ExportState,
        schemas: &HashMap<String, SchemaRef>,
    ) -> Result<()> {
        self.ensure_database().await?;
        let listed = self.list_tables().await?;
        let plan = state.glue_plan(&self.export_id, self.current_views, listed)?;
        let kept: Vec<Option<String>> = stream::iter(plan.tables)
            .map(|(name, steps)| self.publish_table(state, schemas, name, steps))
            .buffer_unordered(*S3_EXPORT_GLUE_CONCURRENCY)
            .try_collect()
            .await?;
        for name in plan.drops {
            if kept.iter().flatten().any(|kept| *kept == name) {
                continue;
            }
            self.glue
                .delete_table()
                .database_name(&self.database)
                .name(name)
                .send()
                .await
                .map_err(|e| aws_error(e, "drop a Glue table"))?;
        }
        Ok(())
    }

    async fn list_tables(&self) -> Result<BTreeMap<String, Table>> {
        let mut listed = BTreeMap::new();
        let mut pages = self
            .glue
            .get_tables()
            .database_name(&self.database)
            .into_paginator()
            .send();
        while let Some(page) = pages.next().await {
            let page = page.map_err(|e| aws_error(e, "list the Glue tables"))?;
            for table in page.table_list.unwrap_or_default() {
                listed.insert(table.name().to_owned(), table);
            }
            ensure!(
                listed.len() <= MAX_LISTED_TABLES,
                ErrorMetadata::bad_request(
                    "S3ExportGlueDatabaseTooLarge",
                    format!(
                        "The export's Glue database {} holds too many tables (over \
                         {MAX_LISTED_TABLES})",
                        self.database
                    ),
                )
            );
        }
        Ok(listed)
    }

    /// Returns the folded table this publish must keep: its view still reads
    /// it, because the write that points the view back at the log failed.
    async fn publish_table(
        &self,
        state: &ExportState,
        schemas: &HashMap<String, SchemaRef>,
        name: String,
        steps: Vec<GlueStep>,
    ) -> Result<Option<String>> {
        for step in steps {
            match step {
                GlueStep::Log(write) => {
                    self.write_table(state, schemas, &name, write).await?;
                },
                GlueStep::Folded(write) => {
                    self.write_table(state, schemas, &folded_name(&name), write)
                        .await?;
                },
                GlueStep::View(source) => {
                    // Best effort: a view older than the folded table it
                    // reads still shows true values, and the next publish
                    // rewrites it.
                    if let Err(mut e) = self.write_view(state, schemas, &name, &source).await {
                        common::errors::report_error(&mut e).await;
                    }
                },
                GlueStep::ViewBeforeDrop(source) => {
                    // The view, the log and the folded table stay as they
                    // are, which reads the table as it was before the
                    // truncate. The next publish plans the same steps again.
                    if let Err(mut e) = self.write_view(state, schemas, &name, &source).await {
                        common::errors::report_error(&mut e).await;
                        return Ok(Some(folded_name(&name)));
                    }
                },
            }
        }
        Ok(None)
    }

    /// Athena reads the Iceberg schema itself, but the Glue console, crawlers
    /// and Lake Formation show the Glue columns.
    #[fastrace::trace]
    async fn write_table(
        &self,
        state: &ExportState,
        schemas: &HashMap<String, SchemaRef>,
        name: &str,
        write: GlueWrite,
    ) -> Result<()> {
        let schema = self.schema(schemas, &write.metadata_location).await?;
        let columns = glue_columns(&schema)?;
        let input = |previous_metadata_location| {
            table_input(
                name,
                &write.metadata_location,
                previous_metadata_location,
                columns,
                &self.export_id,
                state,
            )
        };
        match write.kind {
            GlueWriteKind::Create => {
                self.glue
                    .create_table()
                    .database_name(&self.database)
                    .table_input(input(None)?)
                    .send()
                    .await
                    .map_err(|e| aws_error(e, "create a Glue table"))?;
            },
            GlueWriteKind::Update {
                previous_metadata_location,
                version_id,
            } => {
                self.glue
                    .update_table()
                    .database_name(&self.database)
                    .table_input(input(previous_metadata_location.as_deref())?)
                    .skip_archive(true)
                    .set_version_id(version_id)
                    .send()
                    .await
                    .map_err(|e| aws_error(e, "update a Glue table"))?;
            },
        }
        Ok(())
    }

    // experimental prototype: athena materialized view
    async fn write_view(
        &self,
        state: &ExportState,
        schemas: &HashMap<String, SchemaRef>,
        table: &str,
        source: &ViewSource,
    ) -> Result<()> {
        let schema = self.schema(schemas, &source.log_metadata).await?;
        let input = view_input(
            &self.database,
            table,
            &schema,
            source,
            &self.export_id,
            state,
        )?;
        let update = self
            .glue
            .update_table()
            .database_name(&self.database)
            .table_input(input.clone())
            .send()
            .await;
        match update {
            Ok(_) => Ok(()),
            Err(e)
                if e.as_service_error()
                    .is_some_and(|e| e.is_entity_not_found_exception()) =>
            {
                self.glue
                    .create_table()
                    .database_name(&self.database)
                    .table_input(input)
                    .send()
                    .await
                    .map_err(|e| aws_error(e, "create a Glue view"))?;
                Ok(())
            },
            Err(e) => Err(aws_error(e, "update a Glue view")),
        }
    }

    async fn schema(
        &self,
        schemas: &HashMap<String, SchemaRef>,
        metadata_location: &str,
    ) -> Result<SchemaRef> {
        match schemas.get(metadata_location) {
            Some(schema) => Ok(schema.clone()),
            None => self.read_schema(metadata_location).await,
        }
    }

    #[fastrace::trace]
    async fn read_schema(&self, metadata_location: &str) -> Result<SchemaRef> {
        let key = metadata_location
            .strip_prefix(&format!("s3://{}/", self.bucket))
            .with_context(|| {
                format!("Metadata location {metadata_location} is outside the bucket")
            })?;
        let output = self
            .s3
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| aws_error(e, "read a table's metadata"))?;
        let bytes = collect_bounded(output, "a table's metadata").await?;
        let metadata: TableMetadata =
            serde_json::from_slice(&bytes).context("Cannot parse a table's metadata")?;
        Ok(metadata.current_schema().clone())
    }

    #[fastrace::trace]
    async fn ensure_database(&self) -> Result<()> {
        let result = self
            .glue
            .create_database()
            .database_input(DatabaseInput::builder().name(&self.database).build()?)
            .send()
            .await;
        match result {
            Ok(_) => Ok(()),
            Err(error)
                if error
                    .as_service_error()
                    .is_some_and(|e| e.is_already_exists_exception()) =>
            {
                Ok(())
            },
            Err(error) => Err(aws_error(error, "create the Glue database")),
        }
    }
}

/// AWS error codes that mean the customer's bucket, role or region is set up
/// wrong. Retrying does not fix them; the customer has to.
const DESTINATION_ERROR_CODES: &[&str] = &[
    "AccessDenied",
    "AccessDeniedException",
    "AuthorizationHeaderMalformed",
    "NoSuchBucket",
    "PermanentRedirect",
];

/// Opens and parses the state. Only Porter can have sealed it, and only for
/// this `key` (it holds the export ID), so a state copied from a deleted or
/// sibling export does not open. Anything else means: delete the export and
/// create a new one.
fn unseal_state(encryptor: &RandomEncryptor, key: &str, bytes: Vec<u8>) -> Result<ExportState> {
    let plain = encryptor
        .decrypt_bytes(key.as_bytes(), bytes)
        .map_err(|error| {
            error.context(ErrorMetadata::bad_request(
                "S3ExportStateModified",
                "The export's state file in your bucket was changed, or wasn't written by Convex. \
                 Delete this export and create a new one to start fresh.",
            ))
        })?;
    pb_state::ExportState::decode(&*plain)
        .context("Cannot parse the export state")?
        .try_into()
}

/// The body of `output`, refused before any byte is read when S3 reports it
/// larger than [`MAX_OBJECT_BYTES`].
async fn collect_bounded(output: GetObjectOutput, what: &str) -> Result<Vec<u8>> {
    let length = output.content_length().context("S3 object has no length")?;
    if length > MAX_OBJECT_BYTES {
        bail!(ErrorMetadata::bad_request(
            "S3ExportObjectTooLarge",
            format!(
                "Convex cannot read {what}: it is {length} bytes, more than the \
                 {MAX_OBJECT_BYTES} byte limit"
            ),
        ));
    }
    Ok(output.body.collect().await?.to_vec())
}

/// Wraps an S3 or Glue error. An error the customer must fix in AWS becomes a
/// user error, so the export shows it instead of retrying silently.
fn aws_error<E>(error: SdkError<E, HttpResponse>, action: &str) -> anyhow::Error
where
    E: ProvideErrorMetadata + std::error::Error + Send + Sync + 'static,
{
    let code = error.code().map(str::to_owned);
    let detail = error.message().map(str::to_owned);
    let error = anyhow::Error::new(error).context(format!("Cannot {action}"));
    match code {
        Some(code) if DESTINATION_ERROR_CODES.contains(&code.as_str()) => {
            error.context(ErrorMetadata::bad_request(
                "S3ExportDestinationError",
                format!(
                    "AWS did not let Convex {action}: {code}{}",
                    detail.map(|d| format!(" ({d})")).unwrap_or_default()
                ),
            ))
        },
        _ => error,
    }
}

/// Glue's Hive type names for the primitive types the export writes. Nested
/// values are stored as JSON strings, so nested types never appear.
fn glue_columns(schema: &Schema) -> Result<Vec<Column>> {
    schema
        .as_struct()
        .fields()
        .iter()
        .map(|field| {
            let kind = match &*field.field_type {
                Type::Primitive(PrimitiveType::String) => "string",
                Type::Primitive(PrimitiveType::Long) => "bigint",
                Type::Primitive(PrimitiveType::Double) => "double",
                Type::Primitive(PrimitiveType::Boolean) => "boolean",
                Type::Primitive(PrimitiveType::Binary) => "binary",
                Type::Primitive(PrimitiveType::Timestamptz) => "timestamp",
                other => bail!("Column {} has unsupported type {other}", field.name),
            };
            Ok(Column::builder()
                .name(&field.name)
                .r#type(kind)
                .set_comment(field.doc.clone())
                .build()?)
        })
        .collect()
}

// experimental prototype: athena materialized view
fn view_input(
    database: &str,
    table: &str,
    schema: &Schema,
    source: &ViewSource,
    export_id: &str,
    state: &ExportState,
) -> Result<TableInput> {
    let quote = |name: &str| format!("\"{}\"", name.replace('"', "\"\""));
    let mut names = Vec::new();
    let mut view_columns = Vec::new();
    let mut glue = Vec::new();
    let mut log_columns = Vec::new();
    let mut folded_columns = Vec::new();
    for (field, column) in schema
        .as_struct()
        .fields()
        .iter()
        .zip(glue_columns(schema)?)
    {
        // Athena lowercases identifiers, and a view lists Trino type names.
        let name = column.name().to_lowercase();
        let hive = column.r#type().unwrap_or_default();
        let trino = match hive {
            "string" => "varchar",
            "binary" => "varbinary",
            "timestamp" => "timestamp(6) with time zone",
            other => other,
        };
        log_columns.push(quote(&name));
        folded_columns.push(match source.reads {
            ViewReads::Folded(covers) if field.id > covers.last_column_id => {
                format!("CAST(NULL AS {trino}) AS {}", quote(&name))
            },
            ViewReads::Folded(_) | ViewReads::Log => quote(&name),
        });
        if column.name() == DELETED_COLUMN {
            continue;
        }
        names.push(quote(&name));
        view_columns.push(serde_json::json!({ "name": name, "type": trino }));
        glue.push(Column::builder().name(&name).r#type(hive).build()?);
    }
    let ts = quote(TS_COLUMN);
    let (revisions, newest_first) = match source.reads {
        ViewReads::Log => (
            format!("{}.{}", quote(database), quote(table)),
            format!("{ts} DESC"),
        ),
        // On equal `_ts` the log's copy wins. A view built before the folded
        // table's latest fold reads the revisions between the two folds from
        // both sides, and on the folded side it reads the columns that fold
        // added as NULL.
        ViewReads::Folded(covers) => {
            let from_log = quote("_convex_from_log");
            let revisions = format!(
                "(SELECT {}, false AS {from_log} FROM {}.{} UNION ALL SELECT {}, true AS \
                 {from_log} FROM {}.{} WHERE {ts} > {})",
                folded_columns.join(", "),
                quote(database),
                quote(&folded_name(table)),
                log_columns.join(", "),
                quote(database),
                quote(table),
                i64::try_from(covers.through_ts).context("A fold's through_ts is out of range")?,
            );
            (revisions, format!("{ts} DESC, {from_log} DESC"))
        },
    };
    let sql = format!(
        "SELECT {} FROM (SELECT *, row_number() OVER (PARTITION BY {} ORDER BY {newest_first}) AS \
         \"_convex_rank\" FROM {revisions}) WHERE \"_convex_rank\" = 1 AND NOT {}",
        names.join(", "),
        quote(ID_COLUMN),
        quote(DELETED_COLUMN),
    );
    let definition = serde_json::json!({
        "originalSql": sql,
        "catalog": "awsdatacatalog",
        "schema": database,
        "columns": view_columns,
    });
    let parameters = [
        ("presto_view", "true".to_owned()),
        ("comment", "Presto View".to_owned()),
        (EXPORT_ID_PARAMETER, export_id.to_owned()),
        (PAGE_PARAMETER, state.page.to_string()),
    ]
    .into_iter()
    .chain(source.parameters())
    .map(|(key, value)| (key.to_owned(), value))
    .collect();
    Ok(TableInput::builder()
        .name(current_view_name(table))
        .table_type("VIRTUAL_VIEW")
        .view_original_text(format!(
            "/* Presto View: {} */",
            base64::encode(serde_json::to_vec(&definition)?)
        ))
        .view_expanded_text("/* Presto View */")
        .set_parameters(Some(parameters))
        .storage_descriptor(StorageDescriptor::builder().set_columns(Some(glue)).build())
        .build()?)
}

fn table_input(
    name: &str,
    metadata_location: &str,
    previous: Option<&str>,
    columns: Vec<Column>,
    export_id: &str,
    state: &ExportState,
) -> Result<TableInput> {
    let location = metadata_location
        .rsplit_once("/metadata/")
        .map(|(table, _)| table)
        .context("Metadata location is outside the table's metadata directory")?;
    let mut parameters = HashMap::from([
        ("table_type".to_owned(), "ICEBERG".to_owned()),
        ("metadata_location".to_owned(), metadata_location.to_owned()),
        (EXPORT_ID_PARAMETER.to_owned(), export_id.to_owned()),
        (PAGE_PARAMETER.to_owned(), state.page.to_string()),
    ]);
    if let Some(previous) = previous {
        parameters.insert("previous_metadata_location".to_owned(), previous.to_owned());
    }
    Ok(TableInput::builder()
        .name(name)
        .table_type("EXTERNAL_TABLE")
        .set_parameters(Some(parameters))
        .storage_descriptor(
            StorageDescriptor::builder()
                .location(location)
                .set_columns(Some(columns))
                .build(),
        )
        .build()?)
}
