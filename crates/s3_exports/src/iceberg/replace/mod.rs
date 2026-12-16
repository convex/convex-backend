//! `iceberg` 0.11 commits appends only, and its hooks for other commits are
//! private. This module writes the manifest, the manifest list and the next
//! `metadata.json` with the crate's public writers.

use std::{
    collections::{
        HashMap,
        HashSet,
    },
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
use iceberg::{
    spec::{
        DataFile,
        FormatVersion,
        ManifestContentType,
        ManifestListWriter,
        ManifestWriterBuilder,
        Operation,
        SchemaRef,
        Snapshot,
        Summary,
        TableMetadataBuilder,
        MAIN_BRANCH,
    },
    table::Table,
    MetadataLocation,
    Runtime,
};

/// `schema` becomes the table's current schema. It must keep every column of
/// the table's current schema, with its field ID, since the files the snapshot
/// keeps resolve columns by field ID.
///
/// The files in `remove` stay in storage, and earlier snapshots still read
/// them.
pub(crate) async fn replace_files(
    table: &Table,
    schema: &SchemaRef,
    remove: &HashSet<String>,
    add: Vec<DataFile>,
    summary: HashMap<String, String>,
) -> Result<Table> {
    let metadata = table.metadata();
    ensure!(
        metadata.format_version() == FormatVersion::V2,
        "Cannot replace files in a {} table",
        metadata.format_version()
    );
    for field in metadata.current_schema().as_struct().fields() {
        ensure!(
            schema.field_by_id(field.id) == Some(field),
            "The new schema changes column {} (field ID {})",
            field.name,
            field.id
        );
    }
    let previous_location = table.metadata_location().map(str::to_owned);
    // The builder assigns the schema's ID, which the snapshot records. A dry
    // run learns it.
    let schema_id = TableMetadataBuilder::new_from_metadata(metadata.clone(), None)
        .add_current_schema((**schema).clone())?
        .build()?
        .metadata
        .current_schema_id();
    let file_io = table.file_io();
    let snapshot_id = loop {
        let id = (uuid::Uuid::new_v4().as_u128() as i64) & i64::MAX;
        if metadata.snapshot_by_id(id).is_none() {
            break id;
        }
    };
    let sequence_number = metadata.next_sequence_number();
    let commit_id = uuid::Uuid::new_v4();
    let metadata_dir = format!("{}/metadata", metadata.location());

    // TODO: Each commit rewrites the table's one manifest in full. Carry
    // untouched manifests over once tables have enough files for it to matter.
    let manifest_path = format!("{metadata_dir}/{commit_id}-m0.avro");
    let mut manifest = ManifestWriterBuilder::new(
        file_io.new_output(&manifest_path)?,
        Some(snapshot_id),
        schema.clone(),
        metadata.default_partition_spec().as_ref().clone(),
    )
    .build_v2_data();
    let mut removed = 0;
    if let Some(snapshot) = metadata.current_snapshot() {
        let list = table.manifest_list_reader(snapshot).load().await?;
        for file in list.entries() {
            ensure!(
                file.content == ManifestContentType::Data,
                "Cannot replace files in a table with delete files"
            );
            for entry in table.manifest_reader().read(file).await?.entries() {
                if !entry.is_alive() {
                    continue;
                }
                let data_sequence = entry
                    .sequence_number()
                    .context("A committed manifest entry has no sequence number")?;
                let data_file = entry.data_file().clone();
                if remove.contains(data_file.file_path()) {
                    removed += 1;
                    manifest.add_delete_file(
                        data_file,
                        data_sequence,
                        entry.file_sequence_number,
                    )?;
                } else {
                    let added_in = entry
                        .snapshot_id()
                        .context("A committed manifest entry has no snapshot")?;
                    manifest.add_existing_file(
                        data_file,
                        added_in,
                        data_sequence,
                        entry.file_sequence_number,
                    )?;
                }
            }
        }
    }
    ensure!(
        removed == remove.len(),
        "{} of the {} files to remove are not in the table",
        remove.len() - removed,
        remove.len()
    );
    for data_file in add {
        manifest.add_file(data_file, sequence_number)?;
    }
    let manifest = manifest.write_manifest_file().await?;

    let list_path = format!("{metadata_dir}/snap-{snapshot_id}-0-{commit_id}.avro");
    let mut list = ManifestListWriter::v2(
        file_io.new_output(&list_path)?.writer().await?,
        snapshot_id,
        metadata.current_snapshot_id(),
        sequence_number,
    );
    list.add_manifests(std::iter::once(manifest))?;
    list.close().await?;

    let snapshot = Snapshot::builder()
        .with_snapshot_id(snapshot_id)
        .with_parent_snapshot_id(metadata.current_snapshot_id())
        .with_sequence_number(sequence_number)
        .with_timestamp_ms(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64)
        .with_manifest_list(list_path)
        .with_summary(Summary {
            operation: Operation::Overwrite,
            additional_properties: summary,
        })
        .with_schema_id(schema_id)
        .build();
    let location = match &previous_location {
        Some(previous) => MetadataLocation::from_str(previous)?.with_next_version(),
        None => MetadataLocation::try_new_with_metadata(metadata)?,
    };
    let next = TableMetadataBuilder::new_from_metadata(metadata.clone(), previous_location)
        .add_current_schema((**schema).clone())?
        .set_branch_snapshot(snapshot, MAIN_BRANCH)?
        .build()?
        .metadata;
    next.write_to(file_io, &location).await?;
    Ok(Table::builder()
        .identifier(table.identifier().clone())
        .file_io(file_io.clone())
        .metadata(next)
        .metadata_location(location.to_string())
        .runtime(Runtime::try_current()?)
        .build()?)
}

pub(crate) async fn data_files(table: &Table) -> Result<Vec<DataFile>> {
    let Some(snapshot) = table.metadata().current_snapshot() else {
        return Ok(vec![]);
    };
    let list = table.manifest_list_reader(snapshot).load().await?;
    let mut files = vec![];
    for file in list.entries() {
        let manifest = table.manifest_reader().read(file).await?;
        let alive = manifest.entries().iter().filter(|entry| entry.is_alive());
        files.extend(alive.map(|entry| entry.data_file().clone()));
    }
    Ok(files)
}
