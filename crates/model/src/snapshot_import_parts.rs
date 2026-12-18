use std::{
    ops::Bound::{
        Excluded,
        Unbounded,
    },
    sync::{
        Arc,
        LazyLock,
    },
};

use common::{
    document::{
        ParsedDocument,
        CREATION_TIME_FIELD_PATH,
    },
    runtime::Runtime,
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
    DeveloperDocumentId,
    TableName,
    TableNamespace,
};

use crate::{
    snapshot_imports::{
        types::ImportState,
        SnapshotImportModel,
    },
    SystemIndex,
    SystemTable,
};

pub const SNAPSHOT_IMPORT_PARTS_TABLE: TableName = TableName::const_new("_snapshot_import_parts");
pub static SNAPSHOT_IMPORT_PARTS_BY_IMPORT_ID_AND_PART_NUMBER: LazyLock<
    SystemIndex<SnapshotImportPartsTable>,
> = LazyLock::new(|| {
    SystemIndex::new(
        "by_import_id_and_part_number",
        [
            &"import_id".parse().unwrap(),
            &"part_number".parse().unwrap(),
            &CREATION_TIME_FIELD_PATH,
        ],
    )
    .unwrap()
});

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotImportPart {
    pub import_id: DeveloperDocumentId,
    pub part_number: u16,
    pub part_token: String,
    /// Size of the uploaded part in bytes.
    pub size: u64,
}

#[derive(Serialize, Deserialize)]
pub struct SerializedSnapshotImportPart {
    import_id: String,
    part_number: u16,
    part_token: String,
    size: u64,
}

impl From<SnapshotImportPart> for SerializedSnapshotImportPart {
    fn from(part: SnapshotImportPart) -> Self {
        Self {
            import_id: part.import_id.to_string(),
            part_number: part.part_number,
            part_token: part.part_token,
            size: part.size,
        }
    }
}

impl TryFrom<SerializedSnapshotImportPart> for SnapshotImportPart {
    type Error = anyhow::Error;

    fn try_from(part: SerializedSnapshotImportPart) -> anyhow::Result<Self> {
        Ok(Self {
            import_id: DeveloperDocumentId::decode(&part.import_id)?,
            part_number: part.part_number,
            part_token: part.part_token,
            size: part.size,
        })
    }
}

codegen_convex_serialization!(SnapshotImportPart, SerializedSnapshotImportPart);

pub struct SnapshotImportPartsTable;

impl SystemTable for SnapshotImportPartsTable {
    type Metadata = SnapshotImportPart;

    const TABLE_NAME: TableName = SNAPSHOT_IMPORT_PARTS_TABLE;

    fn indexes() -> Vec<SystemIndex<Self>> {
        vec![SNAPSHOT_IMPORT_PARTS_BY_IMPORT_ID_AND_PART_NUMBER.clone()]
    }
}

pub struct SnapshotImportPartsModel<'a, RT: Runtime> {
    tx: &'a mut Transaction<RT>,
}

impl<'a, RT: Runtime> SnapshotImportPartsModel<'a, RT> {
    pub fn new(tx: &'a mut Transaction<RT>) -> Self {
        Self { tx }
    }

    pub async fn record_part(&mut self, part: SnapshotImportPart) -> anyhow::Result<()> {
        let existing = self
            .tx
            .query_system(
                TableNamespace::Global,
                &SNAPSHOT_IMPORT_PARTS_BY_IMPORT_ID_AND_PART_NUMBER,
            )?
            .eq(&[part.import_id.to_string().as_str()])?
            .eq(&[i64::from(part.part_number)])?
            .unique()
            .await?;
        let mut model = SystemMetadataModel::new_global(self.tx);
        if let Some(existing) = existing {
            model.replace(existing.id(), part.try_into()?).await?;
        } else {
            model
                .insert(&SNAPSHOT_IMPORT_PARTS_TABLE, part.try_into()?)
                .await?;
        }
        Ok(())
    }

    pub async fn list(
        &mut self,
        import_id: DeveloperDocumentId,
    ) -> anyhow::Result<Vec<Arc<ParsedDocument<SnapshotImportPart>>>> {
        self.tx
            .query_system(
                TableNamespace::Global,
                &SNAPSHOT_IMPORT_PARTS_BY_IMPORT_ID_AND_PART_NUMBER,
            )?
            .eq(&[import_id.to_string().as_str()])?
            .all()
            .await
    }

    pub async fn cleanup_batch(
        &mut self,
        cursor: Option<DeveloperDocumentId>,
        limit: usize,
    ) -> anyhow::Result<Option<(Option<DeveloperDocumentId>, usize)>> {
        let index = &*SNAPSHOT_IMPORT_PARTS_BY_IMPORT_ID_AND_PART_NUMBER;
        let previous_import_id = cursor.map(|id| id.to_string());
        let lower_bound = previous_import_id
            .as_deref()
            .map_or(Unbounded, |id| Excluded([id]));
        let (first, _) = self
            .tx
            .query_system(TableNamespace::Global, index)?
            .range((lower_bound, Unbounded))?
            .build()
            .next_page(1)
            .await?;
        let Some(first) = first.first() else {
            return Ok(None);
        };
        let import_id = first.import_id;
        if SnapshotImportModel::new(self.tx)
            .get(import_id)
            .await?
            .is_some_and(|import| matches!(import.state, ImportState::Uploading { .. }))
        {
            return Ok(Some((Some(import_id), 0)));
        }

        let (mut parts, _) = self
            .tx
            .query_system(TableNamespace::Global, index)?
            .eq(&[import_id.to_string().as_str()])?
            .build()
            .next_page(limit)
            .await?;
        // Cached index reads can return more documents than the requested page size.
        parts.truncate(limit);
        for part in &parts {
            SystemMetadataModel::new_global(self.tx)
                .delete(part.id())
                .await?;
        }
        Ok(Some((cursor, parts.len())))
    }
}
