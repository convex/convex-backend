use std::{
    collections::{
        BTreeMap,
        BTreeSet,
        HashMap,
    },
    sync::Arc,
    time::Duration,
};

use anyhow::{
    ensure,
    Context,
    Result,
};
use common::{
    knobs::{
        S3_EXPORT_SNAPSHOT_MIN_AGE,
        S3_EXPORT_TABLE_CONCURRENCY,
    },
    runtime::UnixTimestamp,
};
use errors::ErrorMetadata;
use futures::{
    stream,
    StreamExt,
    TryStreamExt,
};
use iceberg::{
    io::{
        S3_ACCESS_KEY_ID,
        S3_ENDPOINT,
        S3_PATH_STYLE_ACCESS,
        S3_REGION,
        S3_SECRET_ACCESS_KEY,
        S3_SESSION_TOKEN,
    },
    memory::{
        MemoryCatalogBuilder,
        MEMORY_CATALOG_WAREHOUSE,
    },
    spec::SchemaRef,
    table::Table,
    transaction::{
        ApplyTransactionAction,
        Transaction,
    },
    Catalog,
    CatalogBuilder,
    NamespaceIdent,
    TableCreation,
    TableIdent,
};
use iceberg_storage_opendal::OpenDalStorageFactory;
use value::TabletId;

use super::{
    append,
    columns::{
        self,
        metadata_schema,
        AddColumn,
    },
    fold::{
        self,
        FoldOptions,
        FoldProgress,
        FoldStats,
    },
    names::{
        self,
        is_glue_name,
    },
    Change,
};

pub(crate) const ENCODING_PROPERTY: &str = "convex.porter.encoding";
pub(crate) const ENCODING: &str = "convex-change-log-typed-v1";
const RETIRED_PROPERTY: &str = "convex.porter.retired";
// Glue lowercases names, so these record the exact source table.
const COMPONENT_PROPERTY: &str = "convex.porter.component";
const TABLE_PROPERTY: &str = "convex.porter.table";
/// Base32, as in the Glue name.
const TABLET_PROPERTY: &str = "convex.porter.tablet";
// S3 keys are at most 1024 bytes; leave room for Iceberg's file names.
const MAX_LOCATION_BYTES: usize = 896;
const REDIRECT_PROPERTIES: [&str; 3] = [
    "write.data.path",
    "write.metadata.path",
    "write.object-storage.path",
];
/// Live plus retired. The state is rewritten every page, so this bounds it.
/// Matches MAX_USER_TABLES.
const MAX_TABLES: usize = 10_000;

#[derive(Clone)]
pub struct S3Destination {
    pub bucket: String,
    pub region: String,
    pub endpoint_url: Option<String>,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// Set when the keys are a role session rather than an IAM user's keys.
    pub session_token: Option<String>,
}

/// One Convex tablet. `import --replace` and delete-and-recreate make a new
/// tablet under the same name, which exports as a new Iceberg table.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct SourceTable {
    pub component: String,
    pub table: String,
    pub tablet: TabletId,
}

/// One Iceberg table, as the state records it under its Glue name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TableState {
    /// As of first export. The Glue name is built from these and does not
    /// follow a later rename.
    pub component: String,
    pub table: String,
    /// Base32, as in the Glue name.
    pub tablet: String,
    /// Current `metadata.json`; moves every commit.
    pub metadata: String,
    /// Deselected or replaced.
    pub retired: bool,
    /// Set by the first fold. A truncate replaces the whole entry and drops
    /// the pointer with the log it folded.
    pub current: Option<CurrentTable>,
}

/// A change log's current-state table: one row per live document. Its latest
/// snapshot records how far it has folded the log ([`FoldProgress`]). The
/// other fields copy what planning a fold and publishing need. Neither
/// reads the table from S3.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CurrentTable {
    pub metadata: String,
    /// The log's `metadata.json` that the last fold read. While it equals
    /// [`TableState::metadata`], the log has nothing new to fold.
    pub log_metadata: String,
    /// When the fold that wrote `metadata` ran.
    pub folded_at: UnixTimestamp,
    /// What the table at `metadata` holds. `None` in a state saved before
    /// Porter recorded it; the next fold that writes the table sets it.
    pub covers: Option<Coverage>,
}

/// How much of its change log a current-state table holds. A reader
/// combines the table with the log's newer rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Coverage {
    /// [`FoldProgress::through_ts`]: the table holds every revision committed
    /// at or before it.
    pub through_ts: u64,
    /// The highest field ID in the table's schema. A log only gains columns,
    /// each with a higher ID than any before it. A log column with a higher
    /// ID is one the table lacks.
    pub last_column_id: i32,
}

impl Coverage {
    fn of(current: &Table) -> Result<Self> {
        Ok(Self {
            through_ts: FoldProgress::of(current)?.through_ts,
            last_column_id: current.metadata().current_schema().highest_field_id(),
        })
    }
}

/// When [`IcebergChangeWriter::fold_due`] folds a table.
#[derive(Clone, Copy, Debug)]
pub struct FoldSchedule {
    pub now: UnixTimestamp,
    /// A table whose log moved folds again once its last fold is this old.
    pub interval: Duration,
    /// Picks the due table to fold, round-robin. Each due table gets a turn
    /// even when one fold keeps failing. Pass a number that grows by one each
    /// call, such as the page number.
    pub turn: u64,
}

/// The table one call to [`IcebergChangeWriter::fold_due`] folded.
#[derive(Debug)]
pub struct Folded {
    /// The change log's Glue name.
    pub table: String,
    /// `None` when the log moved without new files, as when a property
    /// changed.
    pub stats: Option<FoldStats>,
}

impl TableState {
    pub fn source(&self) -> Result<SourceTable> {
        Ok(SourceTable {
            component: self.component.clone(),
            table: self.table.clone(),
            tablet: names::parse_tablet(&self.tablet)?,
        })
    }
}

pub struct IcebergChangeWriter {
    catalog: Arc<dyn Catalog>,
    namespace: NamespaceIdent,
    warehouse_uri: String,
    tables: BTreeMap<SourceTable, Table>,
    /// Every table ever created, by Glue name. The caller commits it after
    /// the page.
    state: BTreeMap<String, TableState>,
    /// State entries not yet registered in the catalog. Registering reads
    /// metadata from S3, so it waits until a page needs the table.
    unregistered: BTreeMap<String, String>,
    /// Whether `state` lists every table in the namespace. False for a writer
    /// opened on a catalog alone, until retirement reconciles.
    complete: bool,
    snapshot_properties: HashMap<String, String>,
    /// See [`S3_EXPORT_SNAPSHOT_MIN_AGE`].
    min_snapshot_age: Duration,
    /// Parquet bytes this writer has committed to storage. S3 exports bill
    /// these bytes to the customer as data egress.
    bytes_written: u64,
}

impl IcebergChangeWriter {
    /// Writes data and metadata to S3 without touching Glue. Tables start
    /// from `state`; the caller commits [`Self::state`] after the page.
    /// Appends record `snapshot_properties` in their snapshot summary.
    pub async fn staged(
        namespace: &str,
        warehouse_uri: &str,
        destination: S3Destination,
        selected: Vec<SourceTable>,
        state: &BTreeMap<String, TableState>,
        snapshot_properties: HashMap<String, String>,
    ) -> Result<Self> {
        ensure!(
            warehouse_uri.starts_with(&format!("s3://{}/", destination.bucket)),
            "Warehouse does not belong to destination bucket"
        );
        let mut props = HashMap::from([
            (
                MEMORY_CATALOG_WAREHOUSE.to_owned(),
                warehouse_uri.to_owned(),
            ),
            (S3_REGION.to_owned(), destination.region),
            (S3_ACCESS_KEY_ID.to_owned(), destination.access_key_id),
            (
                S3_SECRET_ACCESS_KEY.to_owned(),
                destination.secret_access_key,
            ),
        ]);
        if let Some(token) = destination.session_token {
            props.insert(S3_SESSION_TOKEN.to_owned(), token);
        }
        if let Some(endpoint) = destination.endpoint_url {
            props.insert(S3_ENDPOINT.to_owned(), endpoint);
            props.insert(S3_PATH_STYLE_ACCESS.to_owned(), "true".to_owned());
        }
        let catalog = MemoryCatalogBuilder::default()
            .with_storage_factory(Arc::new(OpenDalStorageFactory::S3 {
                customized_credential_load: None,
            }))
            .load("porter", props)
            .await?;
        Self::staged_with_catalog(
            Arc::new(catalog),
            namespace,
            warehouse_uri,
            selected,
            state,
            snapshot_properties,
        )
        .await
    }

    /// Stages an export using an injected catalog and its storage. The
    /// catalog's namespace must start with no table registrations; `state`
    /// is the complete committed state and its metadata pointers register
    /// lazily as pages use them. Each append
    /// records `snapshot_properties` in its snapshot summary, and
    /// [`Self::bytes_written`] counts Parquet bytes committed by this writer.
    /// The caller commits [`Self::state`] once the page succeeds.
    ///
    /// Use one writer per namespace at a time. To restart with OpenDAL memory
    /// storage, retain the catalog, drop the writer, and clear its
    /// registrations with [`Catalog::drop_table`] before opening the next
    /// writer with saved committed state. `drop_table` preserves files;
    /// `purge_table` deletes them. Building another memory catalog creates
    /// a separate backing store even with the same warehouse URI, which
    /// provides isolation between test cases.
    pub async fn staged_with_catalog(
        catalog: Arc<dyn Catalog>,
        namespace: &str,
        warehouse_uri: &str,
        selected: Vec<SourceTable>,
        state: &BTreeMap<String, TableState>,
        snapshot_properties: HashMap<String, String>,
    ) -> Result<Self> {
        let mut writer = Self::open_empty(catalog, namespace, warehouse_uri).await?;
        ensure!(
            writer
                .catalog
                .list_tables(&writer.namespace)
                .await?
                .is_empty(),
            "Staged catalog namespace must have no table registrations"
        );
        for (name, table) in state {
            ensure!(
                *name == names::glue_name(&table.source()?),
                "State entry {name:?} does not name its source"
            );
            writer
                .unregistered
                .insert(name.clone(), table.metadata.clone());
        }
        writer.state = state.clone();
        writer.complete = true;
        writer.snapshot_properties = snapshot_properties;
        drop(selected);
        Ok(writer)
    }

    /// Every table after this page, by Glue name.
    pub fn state(&self) -> &BTreeMap<String, TableState> {
        &self.state
    }

    pub fn bytes_written(&self) -> u64 {
        self.bytes_written
    }

    /// The schema of each table this writer holds, by its current metadata
    /// file. The Glue mirror builds a table's columns from it.
    pub fn schemas(&self) -> HashMap<String, SchemaRef> {
        self.tables
            .values()
            .filter_map(|table| {
                let location = table.metadata_location()?.to_owned();
                Some((location, table.metadata().current_schema().clone()))
            })
            .collect()
    }

    /// A tablet keeps its first name for the life of the export, even if the
    /// component path changes. Only an unseen tablet gets a fresh name.
    fn name(&self, source: &SourceTable) -> String {
        let tablet = names::tablet_str(source.tablet);
        self.state
            .iter()
            .find(|(_, entry)| entry.tablet == tablet)
            .map(|(name, _)| name.clone())
            .unwrap_or_else(|| names::glue_name(source))
    }

    async fn register(&mut self, name: &str) -> Result<Option<Table>> {
        let Some(location) = self.unregistered.remove(name) else {
            return Ok(None);
        };
        let table = self
            .catalog
            .register_table(
                &TableIdent::new(self.namespace.clone(), name.to_owned()),
                location,
            )
            .await?;
        Ok(Some(table))
    }

    /// Records `table`'s current metadata pointer.
    fn record(&mut self, table: &Table) -> Result<()> {
        let name = table.identifier().name();
        let metadata = table.metadata_location_result()?.to_owned();
        match self.state.get_mut(name) {
            Some(entry) => entry.metadata = metadata,
            None => {
                let source = source_of(table)?;
                let retired = table
                    .metadata()
                    .properties()
                    .get(RETIRED_PROPERTY)
                    .is_some_and(|value| value == "true");
                self.state.insert(
                    name.to_owned(),
                    TableState {
                        component: source.component,
                        table: source.table,
                        tablet: names::tablet_str(source.tablet),
                        metadata,
                        retired,
                        current: None,
                    },
                );
            },
        }
        Ok(())
    }

    async fn open_empty(
        catalog: Arc<dyn Catalog>,
        namespace: &str,
        warehouse_uri: &str,
    ) -> Result<Self> {
        ensure!(
            is_glue_name(namespace),
            "Invalid Glue database name {namespace:?}"
        );
        let namespace = NamespaceIdent::new(namespace.to_owned());
        if !catalog.namespace_exists(&namespace).await? {
            catalog.create_namespace(&namespace, HashMap::new()).await?;
        }
        Ok(Self {
            catalog,
            namespace,
            warehouse_uri: warehouse_uri.trim_end_matches('/').to_owned(),
            tables: BTreeMap::new(),
            state: BTreeMap::new(),
            unregistered: BTreeMap::new(),
            complete: false,
            snapshot_properties: HashMap::new(),
            min_snapshot_age: *S3_EXPORT_SNAPSHOT_MIN_AGE,
            bytes_written: 0,
        })
    }

    /// Each table gets its own directory, so distinct names never share files.
    fn location(&self, name: &str) -> String {
        format!("{}/{name}", self.warehouse_uri)
    }

    fn validate(&self, source: &SourceTable, table: &Table) -> Result<()> {
        let metadata = table.metadata();
        let name = table.identifier().name();
        ensure!(
            name == self.name(source)
                && metadata.location().trim_end_matches('/') == self.location(name),
            modified(
                table,
                "its name or location no longer matches its Convex table"
            )
        );
        // Field columns follow the metadata columns and differ per table.
        ensure!(
            metadata
                .current_schema()
                .as_struct()
                .fields()
                .starts_with(metadata_schema()?.as_struct().fields())
                && metadata.default_partition_spec().is_unpartitioned(),
            modified(table, "its metadata columns or partitioning were changed")
        );
        // These would send writes outside the table's own directory.
        for key in REDIRECT_PROPERTIES {
            ensure!(
                !metadata.properties().contains_key(key),
                modified(table, &format!("it sets {key}"))
            );
        }
        Ok(())
    }

    /// Loads `name` if the catalog has it. A table under this name written by
    /// another tablet means a stale state, so that is an error.
    #[fastrace::trace]
    async fn load_existing(&mut self, source: &SourceTable, name: &str) -> Result<Option<Table>> {
        let table = match self.register(name).await? {
            Some(table) => table,
            None => {
                let ident = TableIdent::new(self.namespace.clone(), name.to_owned());
                if !self.catalog.table_exists(&ident).await? {
                    return Ok(None);
                }
                self.catalog.load_table(&ident).await?
            },
        };
        let owner = source_of(&table)?;
        ensure!(
            owner.tablet == source.tablet,
            modified(&table, "its tablet property names another Convex table")
        );
        if let Some(entry) = self.state.get(name) {
            ensure!(
                entry.component == owner.component && entry.table == owner.table,
                modified(&table, "its component or table property was changed")
            );
        }
        self.validate(source, &table)?;
        Ok(Some(table))
    }

    /// Tables this page creates: new ones plus the truncated ones
    /// [`Self::apply`] recreates. The caller supplies their seed columns.
    pub fn new_tables(
        &self,
        truncated: &[SourceTable],
        changes: &[(SourceTable, Change)],
    ) -> Result<BTreeSet<SourceTable>> {
        let mut new: BTreeSet<SourceTable> = truncated.iter().cloned().collect();
        for (source, _) in changes {
            if !self.state.contains_key(&self.name(source)) {
                new.insert(source.clone());
            }
        }
        Ok(new)
    }

    /// Creates `source`'s table with the metadata columns and `seeds`.
    #[fastrace::trace]
    async fn create(&mut self, source: &SourceTable, seeds: Vec<AddColumn>) -> Result<()> {
        ensure!(
            self.state.len() < MAX_TABLES,
            "An export may create at most {MAX_TABLES} tables"
        );
        let name = self.name(source);
        let location = self.location(&name);
        ensure!(
            location.len() <= MAX_LOCATION_BYTES,
            "Cannot store {source:?}: its S3 location is longer than {MAX_LOCATION_BYTES} bytes"
        );
        let creation = TableCreation::builder()
            .name(name)
            .location(location)
            .schema(metadata_schema()?)
            .properties(HashMap::from([
                (ENCODING_PROPERTY.to_owned(), ENCODING.to_owned()),
                (COMPONENT_PROPERTY.to_owned(), source.component.clone()),
                (TABLE_PROPERTY.to_owned(), source.table.clone()),
                (TABLET_PROPERTY.to_owned(), names::tablet_str(source.tablet)),
            ]))
            .build();
        let table = self.catalog.create_table(&self.namespace, creation).await?;
        let table = columns::commit_columns(&*self.catalog, &table, seeds).await?;
        self.record(&table)?;
        self.tables.insert(source.clone(), table);
        Ok(())
    }

    /// Requires one writer per namespace at a time. An `iceberg` commit rebases
    /// onto the table it reloads by name, so an append that overlaps another
    /// writer's drop and recreate would land in the new table.
    ///
    /// `seeds` holds the columns each table in [`Self::new_tables`] starts
    /// with; a table without an entry starts with the metadata columns only.
    #[fastrace::trace]
    pub async fn apply(
        &mut self,
        truncated: &[SourceTable],
        changes: Vec<(SourceTable, Change)>,
        mut seeds: BTreeMap<SourceTable, Vec<AddColumn>>,
    ) -> Result<()> {
        for source in truncated {
            let name = self.name(source);
            if self.load_existing(source, &name).await?.is_some() {
                self.catalog
                    .drop_table(&TableIdent::new(self.namespace.clone(), name.clone()))
                    .await?;
                self.state.remove(&name);
                self.tables.remove(source);
            }
            self.create(source, seeds.remove(source).unwrap_or_default())
                .await?;
        }
        let mut by_table: BTreeMap<SourceTable, Vec<Change>> = BTreeMap::new();
        for (source, change) in changes {
            by_table.entry(source).or_default().push(change);
        }
        for source in by_table.keys() {
            if !self.tables.contains_key(source) {
                let name = self.name(source);
                match self.load_existing(source, &name).await? {
                    Some(table) => {
                        self.tables.insert(source.clone(), table);
                    },
                    None => {
                        self.create(source, seeds.remove(source).unwrap_or_default())
                            .await?;
                    },
                }
            }
        }
        // Each table commits on its own, so appends to different tables are
        // independent. A page that fails partway is retried whole, and readers
        // dedupe the rows a retry repeats.
        let (catalog, tables, snapshot_properties, min_snapshot_age) = (
            &*self.catalog,
            &self.tables,
            &self.snapshot_properties,
            self.min_snapshot_age,
        );
        let appended: Vec<(SourceTable, Table, u64)> = stream::iter(by_table)
            .map(|(source, changes)| async move {
                let (table, bytes_written) = append(
                    catalog,
                    &tables[&source],
                    &changes,
                    snapshot_properties,
                    min_snapshot_age,
                    super::merge::MERGE_COUNT,
                )
                .await?;
                anyhow::Ok((source, table, bytes_written))
            })
            .buffer_unordered(*S3_EXPORT_TABLE_CONCURRENCY)
            .try_collect()
            .await?;
        for (source, table, bytes_written) in appended {
            self.bytes_written += bytes_written;
            self.record(&table)?;
            self.tables.insert(source, table);
        }
        Ok(())
    }

    /// Sets `convex.porter.retired` on owned tables absent from `selected` and
    /// clears it on the rest. Call this only at a consistent snapshot, when
    /// `selected` lists every source table.
    #[fastrace::trace]
    pub async fn retire_unselected(&mut self, selected: &[SourceTable]) -> Result<()> {
        if !self.complete {
            // Retirement needs every table, not just this page's.
            for name in self.unregistered.keys().cloned().collect::<Vec<_>>() {
                self.register(&name).await?;
            }
            for ident in self.catalog.list_tables(&self.namespace).await? {
                let table = self.catalog.load_table(&ident).await?;
                let source = source_of(&table)?;
                self.validate(&source, &table)?;
                self.record(&table)?;
                self.tables.insert(source, table);
            }
            self.complete = true;
        }
        let mut flips: Vec<(String, SourceTable, bool)> = Vec::new();
        for (name, entry) in &self.state {
            let source = entry.source()?;
            let retired = !selected.iter().any(|s| s.tablet == source.tablet);
            if entry.retired != retired {
                flips.push((name.clone(), source, retired));
            }
        }
        for (name, source, retired) in flips {
            if !self.tables.contains_key(&source) {
                let table = self.load_existing(&source, &name).await?.with_context(|| {
                    format!("The state lists {name}, but the catalog has no such table")
                })?;
                self.tables.insert(source.clone(), table);
            }
            let table = self
                .tables
                .remove(&source)
                .context("table was just loaded")?;
            let tx = Transaction::new(&table);
            let tx = tx
                .update_table_properties()
                .set(RETIRED_PROPERTY.to_owned(), retired.to_string())
                .apply(tx)?;
            let table = tx.commit(&*self.catalog).await?;
            self.record(&table)?;
            self.state
                .get_mut(&name)
                .context("table was just recorded")?
                .retired = retired;
            self.tables.insert(source, table);
        }
        Ok(())
    }

    /// Folds the change log of at most one due table into its current-state
    /// table and records the new pointer in [`Self::state`], which the caller
    /// commits. Returns `None` when no table is due. A fold that fails leaves
    /// [`Self::state`] as it was.
    ///
    /// The logs must hold every revision committed at or before `through_ts`,
    /// as they do once a page's entries so far form a consistent snapshot at
    /// `through_ts`, and later pages must add only newer revisions.
    #[fastrace::trace]
    pub async fn fold_due(
        &mut self,
        schedule: &FoldSchedule,
        through_ts: u64,
        options: &FoldOptions,
    ) -> Result<Option<Folded>> {
        let mut due = due(&self.state, schedule.now, schedule.interval);
        if due.is_empty() {
            return Ok(None);
        }
        let name = due.swap_remove((schedule.turn % due.len() as u64) as usize);
        let stats = self
            .fold_table(&name, schedule.now, through_ts, options)
            .await
            .with_context(|| format!("Cannot fold {name} into its current-state table"))?;
        Ok(Some(Folded { table: name, stats }))
    }

    async fn fold_table(
        &mut self,
        name: &str,
        now: UnixTimestamp,
        through_ts: u64,
        options: &FoldOptions,
    ) -> Result<Option<FoldStats>> {
        let entry = &self.state[name];
        let source = entry.source()?;
        let pointer = entry
            .current
            .as_ref()
            .map(|current| current.metadata.clone());
        let loaded = self
            .tables
            .iter()
            .find(|(loaded, _)| loaded.tablet == source.tablet)
            .map(|(_, log)| log.clone());
        let log = match loaded {
            Some(log) => log,
            None => self.load_existing(&source, name).await?.with_context(|| {
                format!("The state lists {name}, but the catalog has no such table")
            })?,
        };
        let previous = match &pointer {
            Some(metadata) => Some(fold::load_current(&log, metadata).await?),
            None => None,
        };
        let log_metadata = log.metadata_location_result()?.to_owned();
        let folded = match fold::fold(&log, previous.as_ref(), through_ts, options).await? {
            Some((table, stats)) => Some((
                table.metadata_location_result()?.to_owned(),
                Coverage::of(&table)?,
                stats,
            )),
            None => None,
        };
        let entry = self.state.get_mut(name).context("folded a listed table")?;
        match folded {
            Some((metadata, covers, stats)) => {
                entry.current = Some(CurrentTable {
                    metadata,
                    log_metadata,
                    folded_at: now,
                    covers: Some(covers),
                });
                Ok(Some(stats))
            },
            None => {
                let current = entry
                    .current
                    .as_mut()
                    .context("Only a fold onto a current-state table can find nothing to do")?;
                current.log_metadata = log_metadata;
                Ok(None)
            },
        }
    }
}

fn due(
    state: &BTreeMap<String, TableState>,
    now: UnixTimestamp,
    interval: Duration,
) -> Vec<String> {
    let is_due = |entry: &TableState| match &entry.current {
        None => true,
        Some(current) => {
            current.log_metadata != entry.metadata
                && interval_passed_or_clock_skewed(current.folded_at, now, interval)
        },
    };
    state
        .iter()
        .filter(|(_, entry)| !entry.retired && is_due(entry))
        .map(|(name, _)| name.clone())
        .collect()
}

fn interval_passed_or_clock_skewed(
    folded_at: UnixTimestamp,
    now: UnixTimestamp,
    interval: Duration,
) -> bool {
    match now.checked_sub(folded_at) {
        Some(age) => age >= interval,
        None => true,
    }
}

/// The Convex tablet behind `table`. Another encoding (the retired JSON
/// `payload` format) means an older Porter mid-deploy; its rows may be the
/// only copy, so stop rather than drop it.
fn source_of(table: &Table) -> Result<SourceTable> {
    let property = |key| table.metadata().properties().get(key).cloned();
    let encoding = property(ENCODING_PROPERTY).ok_or_else(|| {
        ErrorMetadata::bad_request(
            "S3ExportForeignTable",
            format!(
                "Glue table {} wasn't created by Convex, but the export needs its name. Delete it \
                 and the export will pick back up on its own.",
                table.identifier().name()
            ),
        )
    })?;
    ensure!(
        encoding == ENCODING,
        ErrorMetadata::bad_request(
            "S3ExportTableModified",
            format!(
                "Glue table {} is in the {encoding} format, which this export doesn't write \
                 anymore. Delete this export and create a new one to start fresh in {ENCODING}.",
                table.identifier().name()
            ),
        )
    );
    let required = |key| {
        property(key).ok_or_else(|| modified(table, &format!("its {key} property is missing")))
    };
    Ok(SourceTable {
        component: required(COMPONENT_PROPERTY)?,
        table: required(TABLE_PROPERTY)?,
        tablet: names::parse_tablet(&required(TABLET_PROPERTY)?)
            .map_err(|_| modified(table, "its tablet property is not a tablet ID"))?,
    })
}

/// A user error, so the dashboard shows it: the customer owns the table.
fn modified(table: &Table, what: &str) -> ErrorMetadata {
    ErrorMetadata::bad_request(
        "S3ExportTableModified",
        format!(
            "Glue table {} was changed outside Convex ({what}). Delete this export and create a \
             new one to start fresh.",
            table.identifier().name()
        ),
    )
}
