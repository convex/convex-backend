use std::{
    ops::Bound,
    sync::Arc,
};

use common::{
    document::{
        CreationTime,
        ParseDocument,
        ParsedDocument,
    },
    runtime::Runtime,
    types::ObjectKey,
};
use database::{
    SystemMetadataModel,
    Transaction,
};
use serde::{
    Deserialize,
    Serialize,
};
use value::{
    codegen_convex_serialization,
    ConvexValue,
    DeveloperDocumentId,
    ResolvedDocumentId,
    TableName,
    TableNamespace,
};

use crate::{
    file_storage::types::FileStorageEntry,
    SystemIndex,
    SystemTable,
};

pub const FILE_STORAGE_DELETIONS_TABLE: TableName = TableName::const_new("_file_storage_deletions");

/// An entry for a deleted `_file_storage` document. The system table cleanup
/// worker deletes the entry's object from files storage once the retention
/// passes. The entry's `_creationTime` is the time of the delete.
#[derive(Clone, Debug, PartialEq)]
pub struct FileStorageDeletion {
    pub storage_key: ObjectKey,
    /// The deleted `_file_storage` document, in whichever namespace it lived.
    pub document_id: ResolvedDocumentId,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedFileStorageDeletion {
    storage_key: String,
    tablet_id: String,
    document_id: String,
}

impl From<FileStorageDeletion> for SerializedFileStorageDeletion {
    fn from(deletion: FileStorageDeletion) -> Self {
        Self {
            storage_key: deletion.storage_key.into(),
            tablet_id: deletion.document_id.tablet_id.to_string(),
            document_id: deletion.document_id.developer_id.to_string(),
        }
    }
}

impl TryFrom<SerializedFileStorageDeletion> for FileStorageDeletion {
    type Error = anyhow::Error;

    fn try_from(deletion: SerializedFileStorageDeletion) -> anyhow::Result<Self> {
        Ok(Self {
            storage_key: deletion.storage_key.try_into()?,
            document_id: ResolvedDocumentId::new(
                deletion.tablet_id.parse()?,
                DeveloperDocumentId::decode(&deletion.document_id)?,
            ),
        })
    }
}

codegen_convex_serialization!(FileStorageDeletion, SerializedFileStorageDeletion);

pub struct FileStorageDeletionsTable;

impl SystemTable for FileStorageDeletionsTable {
    type Metadata = FileStorageDeletion;

    const TABLE_NAME: TableName = FILE_STORAGE_DELETIONS_TABLE;

    fn indexes() -> Vec<SystemIndex<Self>> {
        vec![]
    }
}

/// Always in the global namespace, so entries outlive the component that
/// owned the file.
pub struct FileStorageDeletionsModel<'a, RT: Runtime> {
    tx: &'a mut Transaction<RT>,
}

impl<'a, RT: Runtime> FileStorageDeletionsModel<'a, RT> {
    pub fn new(tx: &'a mut Transaction<RT>) -> Self {
        Self { tx }
    }

    /// Uses `insert_metadata` because `ctx.storage.delete` records the entry
    /// in a transaction with the user's identity, which `insert` rejects.
    pub async fn record(
        &mut self,
        deletion: FileStorageDeletion,
    ) -> anyhow::Result<ResolvedDocumentId> {
        SystemMetadataModel::new_global(self.tx)
            .insert_metadata(&FILE_STORAGE_DELETIONS_TABLE, deletion.try_into()?)
            .await
    }

    /// Up to `limit` entries created before `cutoff`, oldest first, starting
    /// after `cursor`.
    pub async fn entries_before(
        &mut self,
        cutoff: CreationTime,
        cursor: Option<(CreationTime, ResolvedDocumentId)>,
        limit: usize,
    ) -> anyhow::Result<Vec<Arc<ParsedDocument<FileStorageDeletion>>>> {
        let cursor = cursor.map(|(creation_time, id)| {
            (
                ConvexValue::from(f64::from(creation_time)),
                ConvexValue::from(id),
            )
        });
        let start = cursor
            .as_ref()
            .map(|(creation_time, id)| [creation_time, id]);
        let start = match &start {
            Some(start) => Bound::Excluded(start.as_slice()),
            None => Bound::Unbounded,
        };
        let cutoff = ConvexValue::from(f64::from(cutoff));
        let end = [&cutoff];
        let index = SystemIndex::<FileStorageDeletionsTable>::by_creation_time();
        let mut query = self
            .tx
            .query_system(TableNamespace::Global, &index)?
            .range::<&ConvexValue, &[&ConvexValue]>((start, Bound::Excluded(end.as_slice())))?
            .build();
        let (entries, _has_more) = query.next_page(limit).await?;
        Ok(entries)
    }

    /// Whether the `_file_storage` document named by `deletion` exists and
    /// still points at the same object.
    pub async fn file_is_live(&mut self, deletion: &FileStorageDeletion) -> anyhow::Result<bool> {
        let Some(document) = self.tx.get(deletion.document_id).await? else {
            return Ok(false);
        };
        let file: ParsedDocument<FileStorageEntry> = document.parse()?;
        Ok(file.storage_key == deletion.storage_key)
    }
}
