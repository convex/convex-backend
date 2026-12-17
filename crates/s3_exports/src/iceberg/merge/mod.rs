//! Each append adds a manifest, and readers open every manifest of the
//! current snapshot to plan a scan. An export table is unpartitioned, so a
//! reader can skip none of them. `iceberg` 0.11 has no manifest rewrite, so
//! this module writes the merged manifests, the manifest list and the next
//! `metadata.json` with the crate's public writers, as [`super::replace`]
//! does.

use std::{
    collections::HashMap,
    str::FromStr,
    time::{
        SystemTime,
        UNIX_EPOCH,
    },
};

use anyhow::{
    ensure,
    Context,
    Result,
};
use futures::{
    stream,
    StreamExt as _,
    TryStreamExt as _,
};
use iceberg::{
    spec::{
        FormatVersion,
        ManifestContentType,
        ManifestFile,
        ManifestListWriter,
        ManifestWriter,
        ManifestWriterBuilder,
        Operation,
        Snapshot,
        Summary,
        TableMetadataBuilder,
        MAIN_BRANCH,
    },
    table::Table,
    Catalog,
    MetadataLocation,
};

/// Manifests with room that a table collects before an append merges them,
/// Java Iceberg's default.
pub(crate) const MERGE_COUNT: usize = 100;

/// Data files per merged manifest. A merged entry takes about 270 bytes, so a
/// full manifest is about 5 MB, near the 8 MB that Java Iceberg targets.
/// Manifests with this many files are full and carry over unchanged.
const MANIFEST_FILES: u64 = 20_000;

/// Manifests a merge reads from S3 at once. Each read is one small GET, and
/// reading them one at a time took about 65 ms per manifest.
const MANIFEST_READS: usize = 32;

/// Small manifests one merge rewrites at most. A table with a longer backlog,
/// such as one that exported for months before merging existed, works through
/// it over the following appends, a few seconds each.
const MERGE_MAX_MANIFESTS: usize = 2_000;

pub(crate) async fn merge(
    catalog: &dyn Catalog,
    table: &Table,
    min_manifests: usize,
) -> Result<Option<Table>> {
    match write_merged(table, min_manifests, MERGE_MAX_MANIFESTS, MANIFEST_FILES).await? {
        Some(location) => Ok(Some(register(catalog, table, location).await?)),
        None => Ok(None),
    }
}

/// Writes a `replace` snapshot that merges the current snapshot's manifests
/// with fewer than `max_files` data files into manifests of up to `max_files`
/// files each, taking at most `max_manifests` of them. Returns the new
/// `metadata.json`, or `None` when fewer than `min_manifests` manifests have
/// room. The table and its catalog are
/// unchanged until [`register`] points them at the new metadata.
///
/// Every data file keeps the snapshot ID and the data and file sequence
/// numbers it was committed with, so a scan reads the same files and
/// [`super::fold`] still folds only files newer than its last fold.
async fn write_merged(
    table: &Table,
    min_manifests: usize,
    max_manifests: usize,
    max_files: u64,
) -> Result<Option<MetadataLocation>> {
    let metadata = table.metadata();
    ensure!(
        metadata.format_version() == FormatVersion::V2,
        "Cannot merge manifests in a {} table",
        metadata.format_version()
    );
    let Some(parent) = metadata.current_snapshot() else {
        return Ok(None);
    };
    let list = table.manifest_list_reader(parent).load().await?;
    let (mut small, mut kept): (Vec<ManifestFile>, Vec<ManifestFile>) = list
        .entries()
        .iter()
        .cloned()
        .partition(|manifest| file_count(manifest) < max_files);
    if small.len() < min_manifests.max(2) {
        return Ok(None);
    }
    kept.extend(small.split_off(small.len().min(max_manifests)));
    let spec = metadata.default_partition_spec();
    for manifest in &small {
        ensure!(
            manifest.content == ManifestContentType::Data,
            "Cannot merge delete manifests"
        );
        ensure!(
            manifest.partition_spec_id == spec.spec_id(),
            "Cannot merge manifests of partition spec {}",
            manifest.partition_spec_id
        );
    }

    let snapshot_id = loop {
        let id = (uuid::Uuid::new_v4().as_u128() as i64) & i64::MAX;
        if metadata.snapshot_by_id(id).is_none() {
            break id;
        }
    };
    let sequence_number = metadata.next_sequence_number();
    let commit_id = uuid::Uuid::new_v4();
    let metadata_dir = format!("{}/metadata", metadata.location());
    let file_io = table.file_io();
    let new_writer = |index: usize| -> Result<ManifestWriter> {
        let path = format!("{metadata_dir}/{commit_id}-m{index}.avro");
        Ok(ManifestWriterBuilder::new(
            file_io.new_output(&path)?,
            Some(snapshot_id),
            metadata.current_schema().clone(),
            spec.as_ref().clone(),
        )
        .build_v2_data())
    };

    let mut written = vec![];
    let mut writer = new_writer(0)?;
    let mut in_writer = 0;
    let mut files = 0;
    // Porter spawns this future, and building the reads up front keeps it
    // `Send`.
    let reads: Vec<_> = small
        .iter()
        .map(|manifest| table.manifest_reader().read(manifest))
        .collect();
    let mut loaded = stream::iter(reads).buffered(MANIFEST_READS);
    while let Some(manifest) = loaded.try_next().await? {
        for entry in manifest.entries() {
            if !entry.is_alive() {
                continue;
            }
            writer.add_existing_file(
                entry.data_file().clone(),
                entry
                    .snapshot_id()
                    .context("A committed manifest entry has no snapshot")?,
                entry
                    .sequence_number()
                    .context("A committed manifest entry has no sequence number")?,
                entry.file_sequence_number,
            )?;
            in_writer += 1;
            files += 1;
            if in_writer == max_files {
                let next = new_writer(written.len() + 1)?;
                written.push(
                    std::mem::replace(&mut writer, next)
                        .write_manifest_file()
                        .await?,
                );
                in_writer = 0;
            }
        }
    }
    if in_writer > 0 {
        written.push(writer.write_manifest_file().await?);
    }
    let manifests_created = written.len();

    let list_path = format!("{metadata_dir}/snap-{snapshot_id}-0-{commit_id}.avro");
    let mut list = ManifestListWriter::v2(
        file_io.new_output(&list_path)?.writer().await?,
        snapshot_id,
        Some(parent.snapshot_id()),
        sequence_number,
    );
    let manifests_kept = kept.len();
    list.add_manifests(written.into_iter().chain(kept))?;
    list.close().await?;

    // `iceberg` derives each snapshot's `total-*` properties from its
    // parent's, and stops counting after a snapshot without them.
    let mut properties: HashMap<String, String> = parent
        .summary()
        .additional_properties
        .iter()
        .filter(|(key, _)| key.starts_with("total-"))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    properties.extend([
        (
            "manifests-created".to_owned(),
            manifests_created.to_string(),
        ),
        ("manifests-kept".to_owned(), manifests_kept.to_string()),
        ("manifests-replaced".to_owned(), small.len().to_string()),
        ("entries-processed".to_owned(), files.to_string()),
    ]);
    let snapshot = Snapshot::builder()
        .with_snapshot_id(snapshot_id)
        .with_parent_snapshot_id(Some(parent.snapshot_id()))
        .with_sequence_number(sequence_number)
        .with_timestamp_ms(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64)
        .with_manifest_list(list_path)
        .with_summary(Summary {
            operation: Operation::Replace,
            additional_properties: properties,
        })
        .with_schema_id(metadata.current_schema_id())
        .build();
    let previous = table.metadata_location_result()?.to_owned();
    let location = MetadataLocation::from_str(&previous)?.with_next_version();
    let next = TableMetadataBuilder::new_from_metadata(metadata.clone(), Some(previous))
        .set_branch_snapshot(snapshot, MAIN_BRANCH)?
        .build()?
        .metadata;
    next.write_to(file_io, &location).await?;
    Ok(Some(location))
}

/// Points `table`'s registration in `catalog` at `location`. A memory catalog
/// takes a new pointer only by registration, and dropping a table keeps its
/// files. Requires one writer per table, since `table` must still be the
/// catalog's current version. If the new registration fails, `table` is
/// registered again, so the next append commits on top of it.
async fn register(
    catalog: &dyn Catalog,
    table: &Table,
    location: MetadataLocation,
) -> Result<Table> {
    let ident = table.identifier();
    catalog.drop_table(ident).await?;
    match catalog.register_table(ident, location.to_string()).await {
        Ok(merged) => Ok(merged),
        Err(e) => {
            // A memory catalog keeps the new pointer when reading it fails.
            let _ = catalog.drop_table(ident).await;
            catalog
                .register_table(ident, table.metadata_location_result()?.to_owned())
                .await?;
            Err(e.into())
        },
    }
}

fn file_count(manifest: &ManifestFile) -> u64 {
    [
        manifest.added_files_count,
        manifest.existing_files_count,
        manifest.deleted_files_count,
    ]
    .into_iter()
    .map(|count| u64::from(count.unwrap_or(0)))
    .sum()
}
