use async_zip::{
    tokio::write::{
        EntryStreamWriter,
        ZipFileWriter,
    },
    Compression,
    ZipEntryBuilder,
};
use bytes::Bytes;
use common::{
    self,
    async_compat::FuturesAsyncWriteCompatExt,
    runtime::tokio_spawn,
    types::TableName,
};
use fastrace::{
    future::FutureExt,
    Span,
};
use futures::{
    pin_mut,
    AsyncWriteExt,
};
use serde_json::Value as JsonValue;
use storage::ChannelWriter;
use tokio::{
    io::{
        AsyncBufRead,
        AsyncWriteExt as _,
    },
    sync::mpsc,
};
use tokio_util::task::AbortOnDropHandle;

static AFTER_DOCUMENTS_CLEAN: Bytes = Bytes::from_static("\n".as_bytes());

// 0o644 => read-write for owner, read for everyone else.
const ZIP_ENTRY_PERMISSIONS: u16 = 0o644;

pub static README_MD_CONTENTS: &str = r#"# Welcome to your Convex snapshot export!

This ZIP file contains a snapshot of the tables in your Convex deployment.

Documents for each table are listed as lines of JSON in
<table_name>/documents.jsonl files.

For details on the format and how to use this snapshot with npx convex import,
check out [the docs](https://docs.convex.dev/database/import-export/export) or
ask us in [Discord](http://convex.dev/community).
"#;

pub struct ZipSnapshotTableUpload<'a> {
    entry_writer: EntryStreamWriter<'a, ChannelWriter>,
}

impl<'a> ZipSnapshotTableUpload<'a> {
    async fn new(
        zip_writer: &'a mut ZipFileWriter<ChannelWriter>,
        path_prefix: &str,
        table_name: TableName,
    ) -> anyhow::Result<Self> {
        let source_path = format!("{path_prefix}{table_name}/documents.jsonl");
        let builder = ZipEntryBuilder::new(source_path.into(), Compression::Deflate)
            .unix_permissions(ZIP_ENTRY_PERMISSIONS);
        let entry_writer = zip_writer.write_entry_stream(builder.build()).await?;
        Ok(Self { entry_writer })
    }

    pub async fn write_json_line(&mut self, json: JsonValue) -> anyhow::Result<()> {
        self.write_serialized_json_line(&serde_json::to_vec(&json)?)
            .await
    }

    async fn write_serialized_json_line(&mut self, line: &[u8]) -> anyhow::Result<()> {
        // Preserve the Deflate write boundaries for byte-identical ZIPs.
        self.entry_writer.write_all(line).await?;
        self.entry_writer.write_all(&AFTER_DOCUMENTS_CLEAN).await?;
        Ok(())
    }

    pub async fn complete(self) -> anyhow::Result<()> {
        self.entry_writer.close().await?;
        Ok(())
    }
}

pub struct ZipSnapshotUpload {
    writer: ZipFileWriter<ChannelWriter>,
}

impl ZipSnapshotUpload {
    pub async fn new(out: ChannelWriter) -> anyhow::Result<Self> {
        let writer = ZipFileWriter::with_tokio(out);
        let mut zip_snapshot_upload = Self { writer };
        zip_snapshot_upload
            .stream_full_file(
                "README.md".to_owned(),
                Compression::Deflate,
                README_MD_CONTENTS.as_bytes(),
            )
            .await?;
        Ok(zip_snapshot_upload)
    }

    #[fastrace::trace]
    pub async fn stream_full_file(
        &mut self,
        path: String,
        compression: Compression,
        contents: impl AsyncBufRead,
    ) -> anyhow::Result<()> {
        let builder =
            ZipEntryBuilder::new(path.into(), compression).unix_permissions(ZIP_ENTRY_PERMISSIONS);
        let mut entry_writer = self
            .writer
            .write_entry_stream(builder.build())
            .await?
            .compat_write();
        pin_mut!(contents);
        tokio::io::copy_buf(&mut contents, &mut entry_writer).await?;
        entry_writer.into_inner().close().await?;
        Ok(())
    }

    pub async fn compress_table(
        mut self,
        path_prefix: &str,
        table_name: TableName,
        mut batches: mpsc::Receiver<Vec<Vec<u8>>>,
    ) -> anyhow::Result<Self> {
        let path_prefix = path_prefix.to_owned();
        let name = "export_worker/compress_table";
        let worker = AbortOnDropHandle::new(tokio_spawn(
            name,
            async move {
                let mut table = self.start_table(&path_prefix, table_name).await?;
                while let Some(batch) = batches.recv().await {
                    for line in batch {
                        table.write_serialized_json_line(&line).await?;
                        tokio::task::consume_budget().await;
                    }
                }
                table.complete().await?;
                Ok(self)
            }
            .in_span(Span::enter_with_local_parent(name)),
        ));
        worker.await?
    }

    pub async fn start_table(
        &mut self,
        path_prefix: &str,
        table_name: TableName,
    ) -> anyhow::Result<ZipSnapshotTableUpload<'_>> {
        ZipSnapshotTableUpload::new(&mut self.writer, path_prefix, table_name).await
    }

    /// System tables have known shape, so we don't need to serialize it.
    pub async fn start_system_table(
        &mut self,
        path_prefix: &str,
        table_name: TableName,
    ) -> anyhow::Result<ZipSnapshotTableUpload<'_>> {
        anyhow::ensure!(table_name.is_system());
        ZipSnapshotTableUpload::new(&mut self.writer, path_prefix, table_name).await
    }

    /// Writes a `generated_schema.jsonl` file with a "uniform" marker to
    /// distinguish it from the previous export format; this parses as
    /// GeneratedSchema::Uniform.
    pub async fn write_legacy_generated_schema(
        &mut self,
        path_prefix: &str,
        table_name: &TableName,
    ) -> anyhow::Result<()> {
        let generated_schema_path = format!("{path_prefix}{table_name}/generated_schema.jsonl");
        let builder = ZipEntryBuilder::new(generated_schema_path.into(), Compression::Deflate)
            .unix_permissions(ZIP_ENTRY_PERMISSIONS);
        let mut entry_writer = self
            .writer
            .write_entry_stream(builder.build())
            .await?
            .compat_write();
        entry_writer
            .write_all(serde_json::to_string("uniform")?.as_bytes())
            .await?;
        entry_writer.write_all(b"\n").await?;
        entry_writer.into_inner().close().await?;
        Ok(())
    }

    pub async fn complete(self) -> anyhow::Result<()> {
        self.writer.close().await?.into_inner().shutdown().await?;
        Ok(())
    }
}
