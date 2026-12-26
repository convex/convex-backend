use std::{
    pin::Pin,
    sync::Arc,
};

use async_trait::async_trait;
use bytes::Bytes;
use common::types::ObjectKey;
use futures::{
    stream,
    Stream,
    StreamExt,
};
use parking_lot::Mutex;

use crate::{
    BufferedUpload,
    Upload,
    UploadExt,
};

const PART_SIZE: usize = 5 * (1 << 20);

#[derive(Default)]
struct RecordingUpload {
    part_sizes: Arc<Mutex<Vec<usize>>>,
}

#[async_trait]
impl Upload for RecordingUpload {
    async fn write(&mut self, data: Bytes) -> anyhow::Result<()> {
        self.part_sizes.lock().push(data.len());
        Ok(())
    }

    async fn try_write_parallel<'a>(
        &'a mut self,
        stream: &mut Pin<Box<dyn Stream<Item = anyhow::Result<Bytes>> + Send + 'a>>,
    ) -> anyhow::Result<()> {
        while let Some(part) = stream.next().await {
            self.write(part?).await?;
        }
        Ok(())
    }

    async fn abort(self: Box<Self>) -> anyhow::Result<()> {
        Ok(())
    }

    async fn complete(self: Box<Self>) -> anyhow::Result<ObjectKey> {
        "test-object".try_into()
    }
}

fn buffered_upload() -> (Box<BufferedUpload>, Arc<Mutex<Vec<usize>>>) {
    let upload = RecordingUpload::default();
    let part_sizes = upload.part_sizes.clone();
    let upload = Box::new(BufferedUpload::new(upload, PART_SIZE, 2 * PART_SIZE));
    (upload, part_sizes)
}

#[tokio::test]
async fn skips_empty_final_part_after_sequential_writes() -> anyhow::Result<()> {
    let (mut upload, part_sizes) = buffered_upload();
    upload.write(Bytes::from(vec![0; PART_SIZE - 1])).await?;
    upload.write(Bytes::from_static(b"ab")).await?;
    let _ = upload.complete().await?;
    assert_eq!(*part_sizes.lock(), [PART_SIZE + 1]);
    Ok(())
}

#[tokio::test]
async fn skips_empty_final_part_after_parallel_writes() -> anyhow::Result<()> {
    let (mut upload, part_sizes) = buffered_upload();
    upload
        .write_parallel(stream::iter([
            Bytes::from(vec![0; PART_SIZE - 1]),
            Bytes::from_static(b"ab"),
        ]))
        .await?;
    let _ = upload.complete().await?;
    assert_eq!(*part_sizes.lock(), [PART_SIZE + 1]);
    Ok(())
}

#[tokio::test]
async fn writes_nonempty_final_part() -> anyhow::Result<()> {
    let (mut upload, part_sizes) = buffered_upload();
    upload
        .write_parallel(stream::iter([
            Bytes::from(vec![0; PART_SIZE]),
            Bytes::from_static(b"a"),
        ]))
        .await?;
    let _ = upload.complete().await?;
    assert_eq!(*part_sizes.lock(), [PART_SIZE, 1]);
    Ok(())
}

#[tokio::test]
async fn writes_one_empty_part_for_empty_upload() -> anyhow::Result<()> {
    let (upload, part_sizes) = buffered_upload();
    let _ = upload.complete().await?;
    assert_eq!(*part_sizes.lock(), [0]);
    Ok(())
}

#[tokio::test]
async fn writes_one_part_at_exactly_the_part_size() -> anyhow::Result<()> {
    let (mut upload, part_sizes) = buffered_upload();
    upload.write(Bytes::from(vec![0; PART_SIZE])).await?;
    let _ = upload.complete().await?;
    assert_eq!(*part_sizes.lock(), [PART_SIZE]);
    Ok(())
}
