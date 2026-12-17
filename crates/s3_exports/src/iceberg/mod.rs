use std::{
    collections::{
        HashMap,
        HashSet,
    },
    time::{
        Duration,
        SystemTime,
        UNIX_EPOCH,
    },
};

use anyhow::Result;
use common::knobs::S3_EXPORT_RETAINED_SNAPSHOTS;
use fastrace::{
    future::FutureExt as _,
    Span,
};
use iceberg::{
    spec::DataFileFormat,
    table::Table,
    transaction::{
        ApplyTransactionAction,
        Transaction,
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
    Catalog,
};
use parquet_iceberg::file::properties::WriterProperties;
use value::ConvexObject;

pub mod columns;
mod fold;
mod merge;
mod names;
mod replace;
mod writer;
pub use fold::{
    fold,
    FoldOptions,
    FoldProgress,
    FoldStats,
};
pub use names::{
    compacted_table_of,
    current_view_of,
};
pub(crate) use names::{
    current_view_name,
    folded_name,
};
pub use writer::{
    Coverage,
    CurrentTable,
    FoldSchedule,
    Folded,
    IcebergChangeWriter,
    S3Destination,
    SourceTable,
    TableState,
};

/// One document revision in a table's change log. A `None` document records a
/// deletion.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub id: String,
    pub ts: u64,
    pub document: Option<ConvexObject>,
}

/// Appends `changes` to `table` as one snapshot, adding columns as needed,
/// then merges the table's manifests once enough have collected. Returns the
/// table and the Parquet bytes written. One row per revision;
/// readers take the latest `_ts` per `_id` and skip deletes. A retried page
/// can repeat rows, so readers dedupe on (`_id`, `_ts`).
#[fastrace::trace]
pub(crate) async fn append(
    catalog: &dyn Catalog,
    table: &Table,
    changes: &[Change],
    snapshot_properties: &HashMap<String, String>,
    min_snapshot_age: Duration,
    manifest_merge_count: usize,
) -> Result<(Table, u64)> {
    let before = table;
    let table = &columns::add_columns(catalog, table, changes).await?;
    let batch = columns::batch(table.metadata().current_schema(), changes)?;
    let schema = table.metadata().current_schema().clone();
    let mut writer =
        DataFileWriterBuilder::new(RollingFileWriterBuilder::new_with_default_file_size(
            ParquetWriterBuilder::new(WriterProperties::default(), schema),
            table.file_io().clone(),
            DefaultLocationGenerator::new(table.metadata())?,
            // The generator numbers files from zero per writer, so the prefix keeps
            // file names unique across appends.
            DefaultFileNameGenerator::new(
                uuid::Uuid::new_v4().to_string(),
                None,
                DataFileFormat::Parquet,
            ),
        ))
        .build(None)
        .await?;
    let files = async {
        writer.write(batch).await?;
        writer.close().await
    }
    .in_span(Span::enter_with_local_parent("append::write_data_file"))
    .await?;
    let bytes_written = files.iter().map(|file| file.file_size_in_bytes()).sum();
    let tx = Transaction::new(table);
    // A cutoff of now would keep snapshots committed in this millisecond.
    let cutoff_ms = if min_snapshot_age.is_zero() {
        i64::MAX
    } else {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?;
        now.saturating_sub(min_snapshot_age).as_millis() as i64
    };
    // Expire before appending, so the expiry's ref check sees the table as
    // loaded. Expiry rewrites metadata only; `delete_unreferenced` removes
    // the files once the commit lands.
    let tx = tx
        .expire_snapshots()
        .expire_older_than_ms(cutoff_ms)
        .retain_last(*S3_EXPORT_RETAINED_SNAPSHOTS - 1)
        .apply(tx)?;
    // File names are UUID-prefixed, so the duplicate check, which reads every
    // manifest, can never fire.
    let tx = tx
        .fast_append()
        .with_check_duplicate(false)
        .set_snapshot_properties(snapshot_properties.clone())
        .add_data_files(files)
        .apply(tx)?;
    let table = tx
        .commit(catalog)
        .in_span(Span::enter_with_local_parent("append::commit"))
        .await?;
    let table = match merge::merge(catalog, &table, manifest_merge_count)
        .in_span(Span::enter_with_local_parent("append::merge_manifests"))
        .await
    {
        Ok(Some(merged)) => merged,
        Ok(None) => table,
        // The append is committed, and the next append tries the merge again.
        Err(mut e) => {
            common::errors::report_error(&mut e).await;
            table
        },
    };
    delete_unreferenced(before, &table)
        .in_span(Span::enter_with_local_parent("append::delete_unreferenced"))
        .await;
    Ok((table, bytes_written))
}

/// Deletes expired snapshots' manifest lists and the `metadata.json` versions
/// dropped from the metadata log. Best effort: the page is committed.
async fn delete_unreferenced(before: &Table, after: &Table) {
    let snapshots: HashSet<i64> = after
        .metadata()
        .snapshots()
        .map(|snapshot| snapshot.snapshot_id())
        .collect();
    let versions: HashSet<&str> = after
        .metadata()
        .metadata_log()
        .iter()
        .map(|version| version.metadata_file.as_str())
        .collect();
    let manifest_lists = before
        .metadata()
        .snapshots()
        .filter(|snapshot| !snapshots.contains(&snapshot.snapshot_id()))
        .map(|snapshot| snapshot.manifest_list());
    let dropped_versions = before
        .metadata()
        .metadata_log()
        .iter()
        .map(|version| version.metadata_file.as_str())
        .filter(|file| !versions.contains(file));
    for path in manifest_lists.chain(dropped_versions) {
        // A format-version 1 snapshot can list its manifests inline.
        if path.is_empty() || after.metadata_location() == Some(path) {
            continue;
        }
        if let Err(error) = after.file_io().delete(path).await {
            let mut error = anyhow::Error::from(error)
                .context(format!("Cannot delete expired metadata file {path}"));
            common::errors::report_error(&mut error).await;
        }
    }
}
