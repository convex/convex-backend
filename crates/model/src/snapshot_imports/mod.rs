use std::{
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use common::{
    components::ComponentPath,
    document::{
        CreationTime,
        ParseDocument,
        ParsedDocument,
    },
    maybe_val,
    query::{
        Expression,
        Order,
    },
    runtime::Runtime,
    types::FullyQualifiedObjectKey,
};
use database::{
    patch_value,
    ResolvedQuery,
    SystemMetadataModel,
    Transaction,
};
use errors::ErrorMetadata;
use storage::ClientDrivenUploadToken;
use sync_types::Timestamp;
use types::ImportRequestor;
use value::{
    ConvexObject,
    ConvexValue,
    DeveloperDocumentId,
    TableName,
    TableNamespace,
    TabletId,
};

use self::types::{
    ImportFormat,
    ImportMode,
    ImportState,
    ImportTableCheckpoint,
    SnapshotImport,
    SnapshotImportObjectKey,
};
use crate::{
    snapshot_import_parts::{
        SnapshotImportPart,
        SnapshotImportPartsModel,
    },
    SystemIndex,
    SystemTable,
};

pub mod types;

pub const SNAPSHOT_IMPORTS_TABLE: TableName = TableName::const_new("_snapshot_imports");

pub struct SnapshotImportsTable;
impl SystemTable for SnapshotImportsTable {
    type Metadata = SnapshotImport;

    const TABLE_NAME: TableName = SNAPSHOT_IMPORTS_TABLE;

    fn indexes() -> Vec<SystemIndex<Self>> {
        vec![]
    }
}

pub struct SnapshotImportModel<'a, RT: Runtime> {
    tx: &'a mut Transaction<RT>,
}

impl<'a, RT: Runtime> SnapshotImportModel<'a, RT> {
    pub fn new(tx: &'a mut Transaction<RT>) -> Self {
        Self { tx }
    }

    pub async fn get(
        &mut self,
        id: DeveloperDocumentId,
    ) -> anyhow::Result<Option<ParsedDocument<SnapshotImport>>> {
        match self
            .tx
            .get_system::<SnapshotImportsTable>(TableNamespace::Global, id)
            .await?
        {
            None => Ok(None),
            Some(doc) => Ok(Some(Arc::unwrap_or_clone(doc))),
        }
    }

    pub async fn list(&mut self) -> anyhow::Result<Vec<ParsedDocument<SnapshotImport>>> {
        Ok(self
            .tx
            .query_system(
                TableNamespace::Global,
                &SystemIndex::<SnapshotImportsTable>::by_creation_time(),
            )?
            .all()
            .await?
            .into_iter()
            .map(Arc::unwrap_or_clone)
            .collect())
    }

    pub async fn start_import(
        &mut self,
        format: ImportFormat,
        mode: ImportMode,
        component_path: ComponentPath,
        object_key: FullyQualifiedObjectKey,
        requestor: ImportRequestor,
    ) -> anyhow::Result<DeveloperDocumentId> {
        self.insert_import(
            ImportState::Uploaded,
            format,
            mode,
            component_path,
            Some(object_key),
            requestor,
        )
        .await
    }

    pub async fn start_upload(
        &mut self,
        format: ImportFormat,
        mode: ImportMode,
        component_path: ComponentPath,
        upload_token: ClientDrivenUploadToken,
    ) -> anyhow::Result<DeveloperDocumentId> {
        self.insert_import(
            ImportState::Uploading {
                upload_token: upload_token.0,
            },
            format,
            mode,
            component_path,
            None,
            ImportRequestor::SnapshotImport,
        )
        .await
    }

    async fn insert_import(
        &mut self,
        state: ImportState,
        format: ImportFormat,
        mode: ImportMode,
        component_path: ComponentPath,
        object_key: Option<FullyQualifiedObjectKey>,
        requestor: ImportRequestor,
    ) -> anyhow::Result<DeveloperDocumentId> {
        let snapshot_import = SnapshotImport {
            state,
            format,
            mode,
            component_path,
            object_key: object_key.map(SnapshotImportObjectKey::FullyQualified),
            member_id: self.tx.identity().member_id(),
            checkpoints: None,
            requestor,
        };
        let id = SystemMetadataModel::new_global(self.tx)
            .insert(
                &SnapshotImportsTable::TABLE_NAME,
                snapshot_import.try_into()?,
            )
            .await?;
        Ok(id.developer_id)
    }

    pub async fn must_get(
        &mut self,
        id: DeveloperDocumentId,
    ) -> anyhow::Result<ParsedDocument<SnapshotImport>> {
        self.get(id).await?.context(ErrorMetadata::not_found(
            "ImportNotFound",
            format!("import {id} not found"),
        ))
    }

    async fn update_state(
        &mut self,
        id: DeveloperDocumentId,
        new_state: impl FnOnce(ImportState) -> ImportState,
    ) -> anyhow::Result<()> {
        let (id, doc) = self.must_get(id).await?.into_id_and_value();
        let current_state = doc.state;
        let new_state = new_state(current_state.clone());
        match (&current_state, &new_state) {
            (ImportState::Uploading { .. }, ImportState::Failed(..))
            | (ImportState::Uploaded, ImportState::WaitingForConfirmation { .. })
            | (ImportState::Uploaded, ImportState::Failed(..))
            | (ImportState::WaitingForConfirmation { .. }, ImportState::InProgress { .. })
            | (ImportState::WaitingForConfirmation { .. }, ImportState::Failed { .. })
            | (ImportState::InProgress { .. }, ImportState::InProgress { .. })
            | (ImportState::InProgress { .. }, ImportState::Completed { .. })
            | (ImportState::InProgress { .. }, ImportState::Failed(..)) => {},
            (..) => {
                anyhow::bail!("invalid import state transition {current_state:?} -> {new_state:?}")
            },
        }
        SystemMetadataModel::new_global(self.tx)
            .patch(
                id,
                patch_value!("state" => Some(ConvexValue::Object(new_state.try_into()?)))?,
            )
            .await?;
        Ok(())
    }

    async fn update_checkpoints(
        &mut self,
        id: DeveloperDocumentId,
        update_checkpoints: impl FnOnce(&mut Vec<ImportTableCheckpoint>),
    ) -> anyhow::Result<()> {
        let mut import = self.must_get(id).await?;
        let mut checkpoints = import.checkpoints.clone().unwrap_or_default();
        update_checkpoints(&mut checkpoints);
        import.checkpoints = Some(checkpoints);
        SystemMetadataModel::new_global(self.tx)
            .replace(import.id(), import.into_value().try_into()?)
            .await?;
        Ok(())
    }

    pub async fn mark_waiting_for_confirmation(
        &mut self,
        id: DeveloperDocumentId,
        info_message: String,
        require_manual_confirmation: bool,
        new_checkpoints: Vec<ImportTableCheckpoint>,
    ) -> anyhow::Result<()> {
        self.update_state(id, move |_| ImportState::WaitingForConfirmation {
            info_message,
            require_manual_confirmation,
        })
        .await?;
        self.update_checkpoints(id, move |checkpoints| {
            *checkpoints = new_checkpoints;
        })
        .await
    }

    pub async fn confirm_import(&mut self, id: DeveloperDocumentId) -> anyhow::Result<bool> {
        let current_state = self.must_get(id).await?.into_value().state;
        match current_state {
            ImportState::WaitingForConfirmation { .. } => {
                self.update_state(id, |_| ImportState::InProgress {
                    progress_message: "Importing".to_string(),
                    checkpoint_messages: vec![],
                })
                .await?;
                Ok(true)
            },
            // The CLI prompt may still be open after the dashboard confirms the import.
            ImportState::InProgress { .. } | ImportState::Completed { .. } => Ok(false),
            ImportState::Uploading { .. } => anyhow::bail!(ErrorMetadata::conflict(
                "CannotConfirmImport",
                "Cannot confirm an import that is still uploading"
            )),
            ImportState::Uploaded => anyhow::bail!(ErrorMetadata::conflict(
                "CannotConfirmImport",
                "Cannot confirm an import that is still preparing"
            )),
            ImportState::Failed(_) => anyhow::bail!(ErrorMetadata::conflict(
                "CannotConfirmImport",
                "Cannot confirm an import that has failed"
            )),
        }
    }

    pub async fn cancel_import(&mut self, id: DeveloperDocumentId) -> anyhow::Result<bool> {
        let current_state = self.must_get(id).await?.into_value().state;
        match current_state {
            ImportState::Uploading { .. }
            | ImportState::Uploaded
            | ImportState::WaitingForConfirmation { .. }
            | ImportState::InProgress { .. } => {
                self.fail_import(id, "Import canceled".to_string()).await?;
                Ok(true)
            },
            ImportState::Completed { .. } => anyhow::bail!(ErrorMetadata::conflict(
                "CannotCancelImport",
                "Cannot cancel an import that has completed"
            )),
            ImportState::Failed(_) => Ok(false),
        }
    }

    pub async fn upload_token(
        &mut self,
        id: DeveloperDocumentId,
    ) -> anyhow::Result<ClientDrivenUploadToken> {
        let import = self.must_get(id).await?;
        let upload_token = Self::require_uploading(&import.state)?;
        Ok(ClientDrivenUploadToken(upload_token.to_owned()))
    }

    pub async fn record_uploaded_part(&mut self, part: SnapshotImportPart) -> anyhow::Result<()> {
        Self::require_uploading(&self.must_get(part.import_id).await?.state)?;
        SnapshotImportPartsModel::new(self.tx)
            .record_part(part)
            .await
    }

    pub async fn complete_upload(
        &mut self,
        id: DeveloperDocumentId,
        object_key: FullyQualifiedObjectKey,
    ) -> anyhow::Result<()> {
        let (id, mut import) = self.must_get(id).await?.into_id_and_value();
        if matches!(import.state, ImportState::Uploading { .. }) {
            import.state = ImportState::Uploaded;
            import.object_key = Some(SnapshotImportObjectKey::FullyQualified(object_key));
            SystemMetadataModel::new_global(self.tx)
                .replace(id, import.try_into()?)
                .await?;
        }
        Ok(())
    }

    fn require_uploading(state: &ImportState) -> anyhow::Result<&str> {
        let ImportState::Uploading { upload_token } = state else {
            anyhow::bail!(ErrorMetadata::conflict(
                "ImportNotUploading",
                "Import job is not uploading",
            ));
        };
        Ok(upload_token)
    }

    pub async fn complete_import(
        &mut self,
        id: DeveloperDocumentId,
        ts: Timestamp,
        num_rows_written: u64,
    ) -> anyhow::Result<()> {
        self.update_state(id, move |_| ImportState::Completed {
            ts,
            num_rows_written: num_rows_written as i64,
        })
        .await
    }

    pub async fn fail_import(
        &mut self,
        id: DeveloperDocumentId,
        error_message: String,
    ) -> anyhow::Result<()> {
        self.update_state(id, move |_| ImportState::Failed(error_message))
            .await
    }

    pub async fn expire_stale_imports(
        &mut self,
        now: CreationTime,
        max_age: Duration,
        limit: usize,
    ) -> anyhow::Result<usize> {
        let state_field = Expression::Field("state.state".parse()?);
        let is_state = |state| {
            Expression::Eq(
                Box::new(state_field.clone()),
                Box::new(Expression::Literal(state)),
            )
        };
        let query =
            common::query::Query::full_table_scan(SNAPSHOT_IMPORTS_TABLE.clone(), Order::Asc)
                .filter(Expression::Or(vec![
                    is_state(maybe_val!("uploading")),
                    is_state(maybe_val!("waiting_for_confirmation")),
                ]));
        let mut query_stream = ResolvedQuery::new(self.tx, TableNamespace::Global, query)?;
        let mut expired = 0;
        while expired < limit
            && let Some(import) = query_stream.next(self.tx, None).await?
        {
            let age =
                Duration::from_millis((f64::from(now) - f64::from(import.creation_time())) as u64);
            if age > max_age {
                let import: ParsedDocument<SnapshotImport> = import.parse()?;
                let message = if matches!(import.state, ImportState::Uploading { .. }) {
                    "Import upload expired. Start a new import to try again."
                } else {
                    "Import expired before confirmation. Start a new import to try again."
                };
                self.fail_import(import.developer_id(), message.to_string())
                    .await?;
                expired += 1;
            }
        }
        Ok(expired)
    }

    pub async fn checkpoint_tablet_created(
        &mut self,
        id: DeveloperDocumentId,
        component_path: &ComponentPath,
        table_name: &TableName,
        tablet_id: TabletId,
    ) -> anyhow::Result<()> {
        self.update_checkpoints(id, move |checkpoints| {
            if let Some(checkpoint) = checkpoints.iter_mut().find(|c| {
                c.component_path == *component_path && c.display_table_name == *table_name
            }) {
                checkpoint.tablet_id = Some(tablet_id);
            }
        })
        .await
    }

    pub async fn get_table_checkpoint(
        &mut self,
        id: DeveloperDocumentId,
        component_path: &ComponentPath,
        display_table_name: &TableName,
    ) -> anyhow::Result<Option<ImportTableCheckpoint>> {
        let Some(import) = self.get(id).await? else {
            return Ok(None);
        };
        let Some(checkpoints) = &import.checkpoints else {
            return Ok(None);
        };
        Ok(checkpoints
            .iter()
            .find(|c| {
                c.component_path == *component_path && c.display_table_name == *display_table_name
            })
            .cloned())
    }

    pub async fn add_checkpoint_message(
        &mut self,
        id: DeveloperDocumentId,
        checkpoint_message: String,
        component_path: &ComponentPath,
        display_table_name: &TableName,
        num_rows_written: i64,
    ) -> anyhow::Result<()> {
        let mut noop = false;
        let noop_ = &mut noop;
        self.update_checkpoints(id, move |checkpoints| {
            if let Some(checkpoint) = checkpoints.iter_mut().find(|c| {
                c.component_path == *component_path && c.display_table_name == *display_table_name
            }) {
                if num_rows_written <= checkpoint.num_rows_written {
                    *noop_ = true;
                    return;
                }
                checkpoint.num_rows_written = num_rows_written;
            }
        })
        .await?;
        self.update_state(id, move |state| {
            let (progress_message, mut checkpoint_messages) = match state {
                ImportState::InProgress {
                    progress_message,
                    checkpoint_messages,
                } => (progress_message, checkpoint_messages),
                _ => ("Importing".to_string(), vec![]),
            };
            if !checkpoint_messages.contains(&checkpoint_message) {
                checkpoint_messages.push(checkpoint_message.clone());
            }
            let progress_message = if noop {
                progress_message
            } else {
                checkpoint_message
            };
            ImportState::InProgress {
                progress_message,
                checkpoint_messages,
            }
        })
        .await
    }

    pub async fn update_progress_message(
        &mut self,
        id: DeveloperDocumentId,
        progress_message: String,
        component_path: &ComponentPath,
        display_table_name: &TableName,
        num_rows_written: i64,
    ) -> anyhow::Result<()> {
        let mut noop = false;
        let noop_ = &mut noop;
        self.update_checkpoints(id, move |checkpoints| {
            if let Some(checkpoint) = checkpoints.iter_mut().find(|c| {
                c.component_path == *component_path && c.display_table_name == *display_table_name
            }) {
                if checkpoint.num_rows_written > 0
                    && num_rows_written <= checkpoint.num_rows_written
                {
                    *noop_ = true;
                    return;
                }
                checkpoint.num_rows_written = num_rows_written;
            }
        })
        .await?;
        if noop {
            return Ok(());
        }
        self.update_state(id, move |state| {
            let checkpoint_messages = match state {
                ImportState::InProgress {
                    progress_message: _,
                    checkpoint_messages,
                } => checkpoint_messages,
                _ => vec![],
            };
            ImportState::InProgress {
                progress_message,
                checkpoint_messages,
            }
        })
        .await
    }

    pub async fn import_in_state(
        &mut self,
        import_state: ImportState,
    ) -> anyhow::Result<Option<ParsedDocument<SnapshotImport>>> {
        let import_state_type = ConvexObject::try_from(import_state)?
            .get("state")
            .context("should have state field")?
            .clone();
        let query =
            common::query::Query::full_table_scan(SNAPSHOT_IMPORTS_TABLE.clone(), Order::Asc)
                .filter(Expression::Eq(
                    // TODO(lee) change to use an index.
                    Box::new(Expression::Field("state.state".parse()?)),
                    Box::new(Expression::Literal(maybe_val!(import_state_type))),
                ));
        let mut query_stream = ResolvedQuery::new(self.tx, TableNamespace::Global, query)?;
        query_stream
            .next(self.tx, Some(1))
            .await?
            .map(|doc| doc.parse())
            .transpose()
    }
}
