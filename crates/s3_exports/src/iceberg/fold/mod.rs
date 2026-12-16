use std::collections::{
    BTreeSet,
    HashMap,
    HashSet,
};

use anyhow::{
    ensure,
    Context,
    Result,
};
use arrow_iceberg::{
    Array,
    BooleanArray,
    Int64Array,
    RecordBatch,
    StringArray,
    TimestampMicrosecondArray,
};
use futures::{
    stream,
    StreamExt,
    TryStreamExt,
};
use iceberg::{
    scan::FileScanTask,
    spec::{
        DataFile,
        DataFileFormat,
        Datum,
        ManifestContentType,
        PrimitiveLiteral,
        SchemaRef,
        TableMetadataBuilder,
    },
    table::{
        StaticTable,
        Table,
    },
    writer::{
        base_writer::data_file_writer::DataFileWriterBuilder,
        file_writer::{
            location_generator::{
                DefaultFileNameGenerator,
                DefaultLocationGenerator,
            },
            rolling_writer::RollingFileWriterBuilder,
            ParquetWriterBuilder,
        },
        IcebergWriter,
        IcebergWriterBuilder,
    },
    Runtime,
    TableCreation,
    TableIdent,
};
use parquet_iceberg::file::properties::WriterProperties;
use uuid::Uuid;

use super::{
    columns::{
        CREATION_TIME_COLUMN,
        DELETED_COLUMN,
        ID_COLUMN,
        TS_COLUMN,
    },
    replace::{
        data_files,
        replace_files,
    },
    writer::ENCODING_PROPERTY,
};

pub(crate) const CURRENT_ENCODING: &str = "convex-current-typed-v1";
const CURRENT_SUFFIX: &str = "__current";
const LOG_UUID_KEY: &str = "convex.porter.fold.log-uuid";
const LOG_SEQUENCE_NUMBER_KEY: &str = "convex.porter.fold.log-sequence-number";
const THROUGH_TS_KEY: &str = "convex.porter.fold.through-ts";
const READ_CONCURRENCY: usize = 8;

#[derive(Clone, Debug)]
pub struct FoldOptions {
    /// Size in bytes at which the writer starts a new data file.
    pub target_file_bytes: usize,
    /// Rows per call to the writer. The writer starts a new data file only
    /// between calls.
    pub rows_per_write: usize,
    /// A kept file below this size in bytes counts as small.
    pub small_file_bytes: u64,
    /// A fold that would keep this many small files merges them into the
    /// files it writes.
    pub max_small_files: usize,
}

impl Default for FoldOptions {
    fn default() -> Self {
        Self {
            target_file_bytes: 64 << 20,
            rows_per_write: 16_384,
            small_file_bytes: 8 << 20,
            max_small_files: 8,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FoldStats {
    /// Log files and rows the fold read.
    pub tail_files: usize,
    pub tail_rows: usize,
    /// Current files whose `_id` column the fold read to find changed
    /// documents.
    pub files_checked: usize,
    /// Current files the fold replaced because they held a changed document.
    pub files_changed: usize,
    /// Small current files the fold merged into the files it wrote.
    pub files_merged: usize,
    pub files_kept: usize,
    pub files_written: usize,
    pub bytes_written: u64,
    /// Documents in the table after the fold.
    pub documents: u64,
}

/// How far a current-state table has folded its log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FoldProgress {
    /// The log's table UUID. Sequence numbers of another log mean nothing.
    pub log_uuid: Uuid,
    /// The table holds every log file with this data sequence number or lower.
    pub log_sequence_number: i64,
    /// The table holds every revision committed at or before this timestamp.
    /// Readers get the live documents from the table's rows plus the log's
    /// rows after this timestamp, keeping the newest `_ts` per `_id` and
    /// dropping tombstones.
    pub through_ts: u64,
}

impl FoldProgress {
    /// The progress the latest snapshot of `current` records.
    pub fn of(current: &Table) -> Result<Self> {
        let snapshot = current
            .metadata()
            .current_snapshot()
            .context("The current-state table has no snapshot")?;
        let summary = &snapshot.summary().additional_properties;
        let value = |key: &str| {
            summary
                .get(key)
                .with_context(|| format!("The current-state table's snapshot has no {key}"))
        };
        Ok(Self {
            log_uuid: value(LOG_UUID_KEY)?.parse()?,
            log_sequence_number: value(LOG_SEQUENCE_NUMBER_KEY)?.parse()?,
            through_ts: value(THROUGH_TS_KEY)?.parse()?,
        })
    }

    fn summary(&self) -> HashMap<String, String> {
        HashMap::from([
            (LOG_UUID_KEY.to_owned(), self.log_uuid.to_string()),
            (
                LOG_SEQUENCE_NUMBER_KEY.to_owned(),
                self.log_sequence_number.to_string(),
            ),
            (THROUGH_TS_KEY.to_owned(), self.through_ts.to_string()),
        ])
    }
}

struct Plan {
    keep: Vec<DataFile>,
    changed: Vec<DataFile>,
    merged: Vec<DataFile>,
    checked: usize,
}

/// Folds `log` into `current`, its current-state table, and returns the table
/// at the new snapshot. With no `current`, or one that folded another log, the
/// fold creates a new table from the whole log. Returns `None` when `current`
/// already holds every file of `log`.
///
/// The caller guarantees that `log` holds every revision committed at or
/// before `through_ts`, and that rows appended to it later are newer. The
/// snapshot records the later of `through_ts` and the one `current` records.
///
/// No catalog holds the new table. The caller publishes its metadata location.
pub async fn fold(
    log: &Table,
    current: Option<&Table>,
    through_ts: u64,
    options: &FoldOptions,
) -> Result<Option<(Table, FoldStats)>> {
    let log_uuid = log.metadata().uuid();
    let previous = match current {
        Some(table) => Some((table, FoldProgress::of(table)?)),
        None => None,
    };
    let previous = previous.filter(|(_, progress)| progress.log_uuid == log_uuid);
    let folded = previous.map_or(0, |(_, progress)| progress.log_sequence_number);
    let tail_files = files_added_after(log, folded).await?;
    if previous.is_some() && tail_files.is_empty() {
        return Ok(None);
    }
    let progress = FoldProgress {
        log_uuid,
        log_sequence_number: log
            .metadata()
            .current_snapshot()
            .map_or(0, |snapshot| snapshot.sequence_number()),
        through_ts: previous.map_or(through_ts, |(_, progress)| {
            progress.through_ts.max(through_ts)
        }),
    };
    let schema = log.metadata().current_schema();
    let table = match previous {
        Some((table, _)) => table.clone(),
        None => create(log)?,
    };

    // TODO: The fold holds the tail and every file it rewrites in memory. A
    // first fold or a tail that touches every file holds the whole table.
    let tail = Tail(read(log, schema, &tail_files).await?);
    let plan = plan(&table, schema, &Changed::of(&tail)?, options).await?;

    let rewrite: Vec<DataFile> = plan.changed.iter().chain(&plan.merged).cloned().collect();
    let tail_rows = tail.0.iter().map(RecordBatch::num_rows).sum();
    let live = Live::of(read(&table, schema, &rewrite).await?, tail)?;
    let written = write(&table, schema, &live, options).await?;
    let stats = FoldStats {
        tail_files: tail_files.len(),
        tail_rows,
        files_checked: plan.checked,
        files_changed: plan.changed.len(),
        files_merged: plan.merged.len(),
        files_kept: plan.keep.len(),
        files_written: written.len(),
        bytes_written: written.iter().map(DataFile::file_size_in_bytes).sum(),
        documents: plan
            .keep
            .iter()
            .chain(&written)
            .map(DataFile::record_count)
            .sum(),
    };
    let remove = rewrite
        .iter()
        .map(|file| file.file_path().to_owned())
        .collect();
    let table = replace_files(&table, schema, &remove, written, progress.summary()).await?;
    Ok(Some((table, stats)))
}

pub(crate) async fn load_current(log: &Table, metadata: &str) -> Result<Table> {
    let table =
        StaticTable::from_metadata_file(metadata, current_ident(log), log.file_io().clone())
            .await
            .with_context(|| format!("Cannot load the current-state table at {metadata}"))?;
    Ok(table.into_table())
}

fn current_ident(log: &Table) -> TableIdent {
    TableIdent::new(
        log.identifier().namespace().clone(),
        format!("{}{CURRENT_SUFFIX}", log.identifier().name()),
    )
}

/// The table sits next to the log's directory, not in it, where orphan-file
/// cleanup of the log would delete its files.
fn create(log: &Table) -> Result<Table> {
    let ident = current_ident(log);
    let location = format!(
        "{}{CURRENT_SUFFIX}",
        log.metadata().location().trim_end_matches('/')
    );
    let creation = TableCreation::builder()
        .name(ident.name().to_owned())
        .location(location)
        .schema((**log.metadata().current_schema()).clone())
        .properties(HashMap::from([(
            ENCODING_PROPERTY.to_owned(),
            CURRENT_ENCODING.to_owned(),
        )]))
        .build();
    Ok(Table::builder()
        .identifier(ident)
        .file_io(log.file_io().clone())
        .metadata(
            TableMetadataBuilder::from_table_creation(creation)?
                .build()?
                .metadata,
        )
        .runtime(Runtime::try_current()?)
        .build()?)
}

async fn plan(
    current: &Table,
    schema: &SchemaRef,
    changed: &Changed,
    options: &FoldOptions,
) -> Result<Plan> {
    let created_id = field_id(schema, CREATION_TIME_COLUMN)?;
    let (candidates, mut keep): (Vec<_>, Vec<_>) = data_files(current)
        .await?
        .into_iter()
        .partition(|file| changed.may_be_in(file, created_id));
    let id_field = &[field_id(schema, ID_COLUMN)?];
    let reads: Vec<_> = candidates
        .iter()
        .map(|file| async move {
            let ids = read_file(current, schema, file, id_field).await?;
            changed.any_in(&ids)
        })
        .collect();
    let holds: Vec<bool> = stream::iter(reads)
        .buffered(READ_CONCURRENCY)
        .try_collect()
        .await?;
    let checked = candidates.len();
    let mut changed_files = vec![];
    for (file, holds) in candidates.into_iter().zip(holds) {
        match holds {
            true => changed_files.push(file),
            false => keep.push(file),
        }
    }
    let (small, mut keep): (Vec<_>, Vec<_>) = keep
        .into_iter()
        .partition(|file| file.file_size_in_bytes() < options.small_file_bytes);
    let merged = if small.len() >= options.max_small_files {
        small
    } else {
        keep.extend(small);
        vec![]
    };
    Ok(Plan {
        keep,
        changed: changed_files,
        merged,
        checked,
    })
}

/// The log's rows after the ones the current-state table holds.
struct Tail(Vec<RecordBatch>);

/// The documents the tail changes.
struct Changed {
    ids: HashSet<String>,
    created: CreationTimes,
}

enum CreationTimes {
    /// A tombstone has no `_creationTime`. Its document can be in any file.
    Unknown,
    Micros(BTreeSet<i64>),
}

impl Changed {
    fn of(tail: &Tail) -> Result<Self> {
        let columns = tail
            .0
            .iter()
            .map(MetadataColumns::of)
            .collect::<Result<Vec<_>>>()?;
        let ids = columns
            .iter()
            .flat_map(|columns| columns.ids.iter().flatten())
            .map(str::to_owned)
            .collect();
        let created = match columns
            .iter()
            .any(|columns| columns.created.null_count() > 0)
        {
            true => CreationTimes::Unknown,
            false => CreationTimes::Micros(
                columns
                    .iter()
                    .flat_map(|columns| columns.created.iter().flatten())
                    .collect(),
            ),
        };
        Ok(Self { ids, created })
    }

    /// A document keeps its `_creationTime` in every revision. A file whose
    /// `_creationTime` bounds hold none of the tail's holds none of its
    /// documents.
    fn may_be_in(&self, file: &DataFile, created_id: i32) -> bool {
        let created = match &self.created {
            CreationTimes::Unknown => return true,
            CreationTimes::Micros(created) => created,
        };
        let micros =
            |bounds: &HashMap<i32, Datum>| match bounds.get(&created_id).map(Datum::literal) {
                Some(PrimitiveLiteral::Long(micros)) => Some(*micros),
                _ => None,
            };
        let (Some(low), Some(high)) = (micros(file.lower_bounds()), micros(file.upper_bounds()))
        else {
            return true;
        };
        created
            .range(low..)
            .next()
            .is_some_and(|created| *created <= high)
    }

    fn any_in(&self, batches: &[RecordBatch]) -> Result<bool> {
        for batch in batches {
            let ids = column::<StringArray>(batch, ID_COLUMN)?;
            if ids.iter().flatten().any(|id| self.ids.contains(id)) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Row {
    batch: usize,
    row: usize,
}

/// The newest revision of each document, minus tombstones, in
/// `(_creationTime, _id)` order.
struct Live {
    batches: Vec<RecordBatch>,
    rows: Vec<Row>,
}

/// Consecutive rows of one batch.
struct Run {
    start: Row,
    len: usize,
}

impl Live {
    /// On a `_ts` tie the tail's row wins, since the log is the source of
    /// truth. Tail rows that share an `_id` and `_ts` are copies of one
    /// revision from a retried append. Their order does not matter.
    fn of(rewritten: Vec<RecordBatch>, tail: Tail) -> Result<Self> {
        let batches: Vec<RecordBatch> = rewritten.into_iter().chain(tail.0).collect();
        let columns = batches
            .iter()
            .map(MetadataColumns::of)
            .collect::<Result<Vec<_>>>()?;
        let mut newest: HashMap<&str, (i64, Row)> = HashMap::new();
        for (batch, batch_columns) in columns.iter().enumerate() {
            for row in 0..batch_columns.ids.len() {
                let revision = (batch_columns.ts.value(row), Row { batch, row });
                let entry = newest
                    .entry(batch_columns.ids.value(row))
                    .or_insert(revision);
                if revision.0 >= entry.0 {
                    *entry = revision;
                }
            }
        }
        let mut rows: Vec<Row> = newest
            .into_values()
            .map(|(_, row)| row)
            .filter(|row| !columns[row.batch].deleted.value(row.row))
            .collect();
        let key = |row: &Row| {
            let batch = &columns[row.batch];
            let created = batch
                .created
                .is_valid(row.row)
                .then(|| batch.created.value(row.row));
            (created, batch.ids.value(row.row))
        };
        rows.sort_unstable_by(|a, b| key(a).cmp(&key(b)));
        Ok(Self { batches, rows })
    }

    /// The rows as zero-copy slices of at most `max_rows` rows each.
    fn slices(&self, max_rows: usize) -> Vec<RecordBatch> {
        let mut runs: Vec<Run> = vec![];
        for &row in &self.rows {
            match runs.last_mut() {
                Some(run)
                    if run.len < max_rows
                        && row
                            == (Row {
                                batch: run.start.batch,
                                row: run.start.row + run.len,
                            }) =>
                {
                    run.len += 1
                },
                _ => runs.push(Run { start: row, len: 1 }),
            }
        }
        runs.iter()
            .map(|run| self.batches[run.start.batch].slice(run.start.row, run.len))
            .collect()
    }
}

struct MetadataColumns<'a> {
    ids: &'a StringArray,
    ts: &'a Int64Array,
    deleted: &'a BooleanArray,
    created: &'a TimestampMicrosecondArray,
}

impl<'a> MetadataColumns<'a> {
    fn of(batch: &'a RecordBatch) -> Result<Self> {
        Ok(Self {
            ids: column(batch, ID_COLUMN)?,
            ts: column(batch, TS_COLUMN)?,
            deleted: column(batch, DELETED_COLUMN)?,
            created: column(batch, CREATION_TIME_COLUMN)?,
        })
    }
}

fn column<'a, A: Array + 'static>(batch: &'a RecordBatch, name: &str) -> Result<&'a A> {
    batch
        .column_by_name(name)
        .with_context(|| format!("Missing column {name}"))?
        .as_any()
        .downcast_ref()
        .with_context(|| format!("Unexpected Arrow type for {name}"))
}

fn field_id(schema: &SchemaRef, name: &str) -> Result<i32> {
    Ok(schema
        .field_by_name(name)
        .with_context(|| format!("The log has no {name} column"))?
        .id)
}

async fn files_added_after(table: &Table, after: i64) -> Result<Vec<DataFile>> {
    let Some(snapshot) = table.metadata().current_snapshot() else {
        return Ok(vec![]);
    };
    let mut files = vec![];
    for manifest in table.manifest_list_reader(snapshot).load().await?.entries() {
        ensure!(
            manifest.content == ManifestContentType::Data,
            "Cannot fold a log with delete files"
        );
        // A manifest holds no file newer than the commit that wrote it.
        if manifest.sequence_number <= after {
            continue;
        }
        for entry in table.manifest_reader().read(manifest).await?.entries() {
            let sequence = entry
                .sequence_number()
                .context("A committed manifest entry has no sequence number")?;
            if entry.is_alive() && sequence > after {
                files.push(entry.data_file().clone());
            }
        }
    }
    Ok(files)
}

/// A column added after a file was written reads as null.
async fn read(table: &Table, schema: &SchemaRef, files: &[DataFile]) -> Result<Vec<RecordBatch>> {
    let field_ids: Vec<i32> = schema.as_struct().fields().iter().map(|f| f.id).collect();
    let reads: Vec<_> = files
        .iter()
        .map(|file| read_file(table, schema, file, &field_ids))
        .collect();
    let files: Vec<Vec<RecordBatch>> = stream::iter(reads)
        .buffered(READ_CONCURRENCY)
        .try_collect()
        .await?;
    Ok(files.into_iter().flatten().collect())
}

async fn read_file(
    table: &Table,
    schema: &SchemaRef,
    file: &DataFile,
    field_ids: &[i32],
) -> Result<Vec<RecordBatch>> {
    let task = FileScanTask::builder()
        .with_file_size_in_bytes(file.file_size_in_bytes())
        .with_start(0)
        .with_length(file.file_size_in_bytes())
        .with_data_file_path(file.file_path().to_owned())
        .with_data_file_format(file.file_format())
        .with_schema(schema.clone())
        .with_project_field_ids(field_ids.to_vec())
        .with_case_sensitive(true)
        .build()?;
    let batches = table
        .reader_builder()
        .build()
        .read(Box::pin(stream::iter([Ok(task)])))?;
    Ok(batches.stream().try_collect().await?)
}

async fn write(
    table: &Table,
    schema: &SchemaRef,
    live: &Live,
    options: &FoldOptions,
) -> Result<Vec<DataFile>> {
    let mut writer = DataFileWriterBuilder::new(RollingFileWriterBuilder::new(
        ParquetWriterBuilder::new(WriterProperties::default(), schema.clone()),
        options.target_file_bytes,
        table.file_io().clone(),
        DefaultLocationGenerator::new(table.metadata())?,
        DefaultFileNameGenerator::new(Uuid::new_v4().to_string(), None, DataFileFormat::Parquet),
    ))
    .build(None)
    .await?;
    for slice in live.slices(options.rows_per_write) {
        writer.write(slice).await?;
    }
    Ok(writer.close().await?)
}
