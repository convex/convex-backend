use std::{
    cmp,
    collections::{
        BTreeMap,
        BTreeSet,
    },
    ops::Deref,
    sync::Arc,
};

use anyhow::Context;
use common::{
    backoff::Backoff,
    bootstrap_model::index::database_index::IndexedFields,
    document::ResolvedDocument,
    errors::DatabaseTimeoutError,
    index::{
        IndexKey,
        IndexKeyBytes,
    },
    interval::Interval,
    knobs::{
        DOCUMENTS_IN_MEMORY,
        TABLE_ITERATOR_MAX_RETRIES,
        TABLE_ITERATOR_PAGE_SIZE_GROWTH_FULL_PAGES,
        TABLE_ITERATOR_TIMEOUT_INITIAL_BACKOFF,
        TABLE_ITERATOR_TIMEOUT_MAX_BACKOFF,
    },
    persistence::{
        index_scan_attribution::{
            attribute_index_scan,
            IndexScanCaller,
            IndexScanKind,
        },
        new_static_repeatable_recent,
        DocumentLogEntry,
        DocumentPrevTsQuery,
        IndexPrefixBufferLimit,
        LatestDocument,
        PersistenceReader,
        RepeatablePersistence,
        RetentionValidator,
        TimestampRange,
        INDEX_SCAN_SHADOW_PERCENT,
    },
    query::{
        CursorPosition,
        Order,
    },
    runtime::Runtime,
    try_chunks::TryChunksExt,
    types::{
        IndexRef,
        RepeatableTimestamp,
        Timestamp,
    },
    value::ResolvedDocumentId,
};
use errors::ErrorMetadataAnyhowExt;
use futures::{
    future::Either,
    pin_mut,
    stream,
    Stream,
    StreamExt,
    TryStreamExt,
};
use futures_async_stream::try_stream;
use value::{
    InternalDocumentId,
    InternalId,
    TabletId,
};

use crate::metrics::{
    log_page_size,
    log_page_size_reduction,
    page_timer,
};

/// A cursor for use while scanning a table by ID.
///
/// The key is the last element processed thus far.
#[derive(Clone, Debug, Default)]
pub struct TableScanCursor {
    pub index_key: Option<CursorPosition>,
}

impl TableScanCursor {
    pub fn interval(&self) -> Interval {
        match &self.index_key {
            Some(index_key) => {
                let (_, remaining) = Interval::all().split(index_key.clone(), Order::Asc);
                remaining
            },
            None => Interval::all(),
        }
    }

    pub fn advance(&mut self, index_key: CursorPosition) -> anyhow::Result<()> {
        if let Some(existing_key) = &self.index_key {
            anyhow::ensure!(index_key > existing_key);
        }
        self.index_key = Some(index_key);
        Ok(())
    }
}

fn cursor_has_walked(cursor: Option<&CursorPosition>, key: &IndexKeyBytes) -> bool {
    match cursor {
        None => false,
        Some(CursorPosition::End) => true,
        Some(CursorPosition::After(cursor)) => key <= cursor,
    }
}

pub struct TableIterator<RT: Runtime> {
    inner: TableIteratorInner<RT>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapshotSource {
    Page,
    Log,
}

type SnapshotIndexEntry = (SnapshotSource, IndexKeyBytes, LatestDocument);

impl<RT: Runtime> TableIterator<RT> {
    pub fn new(
        runtime: RT,
        snapshot_ts: RepeatableTimestamp,
        persistence: Arc<dyn PersistenceReader>,
        retention_validator: Arc<dyn RetentionValidator>,
        page_size: usize,
    ) -> Self {
        Self {
            inner: TableIteratorInner {
                runtime,
                persistence,
                retention_validator,
                page_size: AdaptivePageSize::new(page_size),
                index_scan_shadow_percent: 0,
                snapshot_ts,
            },
        }
    }

    pub fn with_page_size(mut self, page_size: usize) -> Self {
        self.inner.page_size = AdaptivePageSize::new(page_size);
        self
    }

    pub fn with_index_scan_shadow(mut self, percent: u8) -> Self {
        self.inner.index_scan_shadow_percent = percent;
        self
    }

    /// Create a `MultiTableIterator`, which can iterate multiple tables at the
    /// same snapshot timestamp. This is more efficient than creating a separate
    /// `TableIterator` for each table since each table can share the work of
    /// iterating the document log.
    ///
    /// The iterator will only be able to visit those tables passed to `multi`.
    /// Trying to visit a table that wasn't initially specified will error.
    ///
    /// The iterator keeps some state in memory for each of the `tables`
    /// provided. To reduce memory usage, you can call
    /// [`MultiTableIterator::unregister_table`] if you know that a given table
    /// will not be iterated again.
    ///
    /// Example:
    /// ```no_run
    /// # async fn iterate_example<RT: common::runtime::Runtime>(
    /// #     db: &database::Database<RT>,
    /// #     [table1, table2, table3]: [value::TabletId; 3],
    /// #     by_id: common::types::IndexRef,
    /// #     ts: common::types::RepeatableTimestamp,
    /// # ) -> anyhow::Result<()> {
    /// # use futures::stream::TryStreamExt;
    /// # use std::pin::pin;
    /// let tables = vec![table1, table2, table3];
    /// let page_size = 100;
    /// let mut iterator = db.table_iterator(ts, page_size).multi(tables.clone());
    /// for tablet_id in tables {
    ///     iterator.stream_documents_in_table(tablet_id, by_id, None).try_for_each(async |doc| {
    ///         // handle doc
    ///         Ok(())
    ///     }).await?;
    ///     iterator.unregister_table(tablet_id);
    ///     // afterward, `iterator` can no longer visit `tablet_id`
    /// }
    /// # Ok(())
    /// # }
    /// ```
    pub fn multi(self, tables: Vec<TabletId>) -> MultiTableIterator<RT> {
        MultiTableIterator {
            end_ts: self.inner.snapshot_ts,
            buffered_documents: tables
                .into_iter()
                .map(|tablet_id| (tablet_id, BTreeMap::new()))
                .collect(),
            inner: self.inner,
        }
    }

    pub async fn fetch_page(
        &mut self,
        index_id: IndexRef,
        tablet_id: TabletId,
        cursor: &mut TableScanCursor,
    ) -> anyhow::Result<(Vec<(IndexKeyBytes, LatestDocument)>, RepeatableTimestamp)> {
        let IndexPage {
            documents,
            read_ts,
            next_cursor,
            terminal_error,
        } = self.inner.fetch_page(index_id, tablet_id, cursor).await?;
        if let Some(error) = terminal_error {
            return Err(error);
        }
        *cursor = next_cursor;
        Ok((documents, read_ts))
    }

    #[try_stream(ok = LatestDocument, error = anyhow::Error)]
    pub async fn stream_documents_in_table(
        self,
        tablet_id: TabletId,
        by_id: IndexRef,
        cursor: Option<ResolvedDocumentId>,
    ) {
        let mut iterator = self.multi(vec![]);
        let stream = iterator.stream_documents_in_table(tablet_id, by_id, cursor);
        pin_mut!(stream);
        while let Some(rev) = stream.try_next().await? {
            yield rev;
        }
    }

    #[try_stream(ok = (IndexKeyBytes, LatestDocument), error = anyhow::Error)]
    pub async fn stream_documents_in_table_by_index(
        self,
        tablet_id: TabletId,
        index_id: IndexRef,
        indexed_fields: IndexedFields,
        cursor: Option<CursorPosition>,
    ) {
        let stream = self.stream_documents_in_table_by_index_ordered_with_source(
            tablet_id,
            index_id,
            indexed_fields,
            cursor,
        );
        pin_mut!(stream);
        while let Some((_, key, rev)) = stream.try_next().await? {
            yield (key, rev);
        }
    }

    #[try_stream(ok = SnapshotIndexEntry, error = anyhow::Error)]
    pub async fn stream_documents_in_table_by_index_ordered_with_source(
        self,
        tablet_id: TabletId,
        index_id: IndexRef,
        indexed_fields: IndexedFields,
        cursor: Option<CursorPosition>,
    ) {
        let mut iterator = self.multi(vec![]);
        let stream = iterator.stream_documents_in_table_by_index_ordered_with_source(
            tablet_id,
            index_id,
            indexed_fields,
            cursor,
        );
        pin_mut!(stream);
        while let Some(rev) = stream.try_next().await? {
            yield rev;
        }
    }

    /// Read the snapshot strictly after `cursor`, without retaining changed
    /// document IDs or keys between pages. Page entries are in physical scan
    /// order; log entries can appear before or after their place in that order.
    ///
    /// Only the first post-snapshot change points to the snapshot revision.
    /// Replay it if its key is beyond the previous physical cursor: earlier
    /// pages have already covered keys at or below that cursor, and the current
    /// page read after the change.
    #[try_stream(ok = SnapshotIndexEntry, error = anyhow::Error)]
    pub async fn stream_documents_in_table_by_index_unordered(
        mut self,
        tablet_id: TabletId,
        index_id: IndexRef,
        indexed_fields: IndexedFields,
        cursor: Option<CursorPosition>,
    ) {
        let mut cursor = TableScanCursor { index_key: cursor };
        let snapshot_ts = self.inner.snapshot_ts;
        let mut previous_read_ts = snapshot_ts;
        let pause_client = self.inner.runtime.pause_client();
        while cursor.index_key != Some(CursorPosition::End) {
            pause_client.wait("before_index_page").await;
            let IndexPage {
                documents,
                read_ts,
                next_cursor,
                terminal_error,
            } = self.inner.fetch_page(index_id, tablet_id, &cursor).await?;
            anyhow::ensure!(read_ts >= previous_read_ts);

            for (key, rev) in documents {
                if rev.ts <= *snapshot_ts {
                    tokio::task::consume_budget().await;
                    yield (SnapshotSource::Page, key, rev);
                }
            }

            if read_ts > previous_read_ts {
                let persistence = RepeatablePersistence::new(
                    self.inner.persistence.clone(),
                    read_ts,
                    self.inner.retention_validator.clone(),
                );
                let changed = persistence
                    .load_documents_from_table(
                        tablet_id,
                        TimestampRange::new(previous_read_ts.succ()?..=*read_ts),
                        Order::Asc,
                    )
                    .try_filter_map(|entry| async move {
                        Ok(entry
                            .prev_ts
                            .filter(|&prev_ts| prev_ts <= *snapshot_ts)
                            .map(|prev_ts| (entry.id, PrevTs { prev_ts })))
                    });
                let revisions = self.inner.load_revisions_at_snapshot_ts(changed);
                pin_mut!(revisions);
                while let Some(rev) = revisions.try_next().await? {
                    let key = rev.value.index_key(&indexed_fields).to_bytes();
                    if !cursor_has_walked(cursor.index_key.as_ref(), &key)
                        && (terminal_error.is_none()
                            || cursor_has_walked(next_cursor.index_key.as_ref(), &key))
                    {
                        tokio::task::consume_budget().await;
                        yield (SnapshotSource::Log, key, rev);
                    }
                }
            }
            if let Some(error) = terminal_error {
                Err(error)?;
            }
            cursor = next_cursor;
            previous_read_ts = read_ts;
        }
    }
}

/// Walks a table by reading each page at the latest repeatable timestamp,
/// with no snapshot to reconstruct: unlike [`TableIterator`], it never replays
/// the document log, so its cost stays flat under concurrent writes.
///
/// The walk is NOT a consistent snapshot of the table. Page timestamps are
/// weakly monotonic and at least `min_ts`, each document is its latest
/// revision as of its page's timestamp, and a document modified concurrently
/// with the walk may be observed at either revision (or, for an insert or
/// delete, in either state). Every document that exists unchanged for the
/// whole walk is yielded exactly once, in `by_id` order.
pub struct LatestTableIterator<RT: Runtime> {
    runtime: RT,
    /// Lower bound on page timestamps, so the walk observes every write that
    /// committed before it. The latest repeatable timestamp in persistence
    /// advances only periodically and can lag behind recent commits.
    min_ts: RepeatableTimestamp,
    persistence: Arc<dyn PersistenceReader>,
    retention_validator: Arc<dyn RetentionValidator>,
    page_size: AdaptivePageSize,
    latest_ts_source: LatestTsSource,
}

/// Supplies the "recent" half of a page's read timestamp, saving the
/// persistence round trip that reading the persisted max repeatable timestamp
/// would cost per page. It must return timestamps that are repeatable, within
/// retention, and weakly monotonic across calls;
/// `Database::now_ts_for_reads` qualifies because the committer publishes a
/// timestamp only after its writes are durable, and it is at least the
/// persisted repeatable timestamp.
pub type LatestTsSource = Arc<dyn Fn() -> RepeatableTimestamp + Send + Sync>;

impl<RT: Runtime> LatestTableIterator<RT> {
    pub fn new(
        runtime: RT,
        min_ts: RepeatableTimestamp,
        persistence: Arc<dyn PersistenceReader>,
        retention_validator: Arc<dyn RetentionValidator>,
        page_size: usize,
        latest_ts_source: LatestTsSource,
    ) -> Self {
        Self {
            runtime,
            min_ts,
            persistence,
            retention_validator,
            page_size: AdaptivePageSize::new(page_size),
            latest_ts_source,
        }
    }

    /// Stream every document in the table with the timestamp its page was
    /// read at.
    #[try_stream(ok = (LatestDocument, RepeatableTimestamp), error = anyhow::Error)]
    pub async fn stream_documents_in_table(mut self, tablet_id: TabletId, by_id: IndexRef) {
        let mut cursor = TableScanCursor::default();
        loop {
            let pause_client = self.runtime.pause_client();
            pause_client.wait("before_latest_page").await;
            let IndexPage {
                documents,
                read_ts,
                next_cursor,
                terminal_error,
            } = fetch_page(
                &self.runtime,
                &self.persistence,
                &self.retention_validator,
                &mut self.page_size,
                0,
                self.min_ts,
                Some(&self.latest_ts_source),
                by_id,
                tablet_id,
                &cursor,
            )
            .await?;
            if let Some(error) = terminal_error {
                Err(error)?;
            }
            cursor = next_cursor;
            for (_, doc) in documents {
                tokio::task::consume_budget().await;
                yield (doc, read_ts);
            }
            if matches!(cursor.index_key, Some(CursorPosition::End)) {
                break;
            }
        }
    }
}

struct TableIteratorInner<RT: Runtime> {
    runtime: RT,
    persistence: Arc<dyn PersistenceReader>,
    retention_validator: Arc<dyn RetentionValidator>,
    page_size: AdaptivePageSize,
    index_scan_shadow_percent: u8,
    snapshot_ts: RepeatableTimestamp,
}
pub struct MultiTableIterator<RT: Runtime> {
    inner: TableIteratorInner<RT>,
    end_ts: RepeatableTimestamp,
    // Buffered document metadata between `snapshot_ts` and `end_ts`.
    // This is useful because there is no way to read the document log for just
    // a single table.
    buffered_documents: BufferedDocumentMetadata,
}

// For each table that we are interested in, stores a map containing every
// observed id in that table and its first prev_ts (or None if the first row had
// no prev_ts)
type BufferedDocumentMetadata = BTreeMap<TabletId, BTreeMap<InternalId, Option<PrevTs>>>;

#[derive(Copy, Clone, Debug)]
struct PrevTs {
    prev_ts: Timestamp,
}

impl<RT: Runtime> MultiTableIterator<RT> {
    /// Signal that the given `tablet_id` will not be iterated in the future.
    /// The `tablet_id` must have been provided during this iterator's
    /// construction.
    ///
    /// Calling this is an optimization to reduce memory usage by dropping the
    /// list of changed documents.
    pub fn unregister_table(&mut self, tablet_id: TabletId) -> anyhow::Result<()> {
        self.buffered_documents
            .remove(&tablet_id)
            .context("unregister_table on an unknown table")?;
        Ok(())
    }

    #[try_stream(ok = LatestDocument, error = anyhow::Error)]
    pub async fn stream_documents_in_table(
        &mut self,
        tablet_id: TabletId,
        by_id: IndexRef,
        cursor: Option<ResolvedDocumentId>,
    ) {
        let stream = self.stream_documents_in_table_by_index(
            tablet_id,
            by_id,
            IndexedFields::by_id(),
            cursor.map(|id| CursorPosition::After(IndexKey::new(vec![], id.into()).to_bytes())),
        );
        pin_mut!(stream);
        while let Some((_, rev)) = stream.try_next().await? {
            yield rev;
        }
    }

    /// Wrapper for `stream_documents_in_table` that takes `self` by value, and
    /// yields it back when the stream is finished. This is helpful because the
    /// resulting stream is `'static`.
    #[try_stream(ok = Either<LatestDocument, Self>, error = anyhow::Error)]
    pub async fn into_stream_documents_in_table(
        mut self,
        tablet_id: TabletId,
        by_id: IndexRef,
        cursor: Option<ResolvedDocumentId>,
    ) {
        {
            let stream = self.stream_documents_in_table(tablet_id, by_id, cursor);
            pin_mut!(stream);
            while let Some(rev) = stream.try_next().await? {
                yield Either::Left(rev);
            }
        }
        yield Either::Right(self);
    }

    #[try_stream(ok = (IndexKeyBytes, LatestDocument), error = anyhow::Error)]
    pub async fn stream_documents_in_table_by_index(
        &mut self,
        tablet_id: TabletId,
        index_id: IndexRef,
        indexed_fields: IndexedFields,
        cursor: Option<CursorPosition>,
    ) {
        let stream = self.stream_documents_in_table_by_index_ordered_with_source(
            tablet_id,
            index_id,
            indexed_fields,
            cursor,
        );
        pin_mut!(stream);
        while let Some((_, key, rev)) = stream.try_next().await? {
            yield (key, rev);
        }
    }

    /// Algorithm overview:
    /// Walk a table ordered by an index at snapshot_ts which may be outside
    /// retention, so you can't walk the index directly.
    ///
    /// 1. Walk the index at recent, increasing snapshots, and
    /// collect documents that have not changed since snapshot_ts.
    /// 2. Also walk the document log between snapshot_ts and the increasing
    /// snapshots, and for each changed document look at its revision as of
    /// snapshot_ts.
    /// 3. Merge the results.
    ///
    /// Why it works:
    /// Consider a document that exists in the index at snapshot_ts.
    /// Either it has changed since snapshot_ts, in which case (2) will find
    /// it, or it has not, in which case (1) will find it.
    ///
    /// (2) is implemented by recording the *first* prev_ts (if any) for each
    /// document id encountered in the document log. That prev_ts points to the
    /// document that belongs to the snapshot (or, if null, indicates that the
    /// document is new and doesn't belong in the snapshot).
    ///
    /// The document log can't be filtered by table, so `MultiTableIterator`
    /// additionally remembers this metadata for every table that the caller is
    /// interested in. This allows each subsequent table iteration to continue
    /// where the previous walk left off.
    #[try_stream(ok = SnapshotIndexEntry, error = anyhow::Error)]
    async fn stream_documents_in_table_by_index_ordered_with_source(
        &mut self,
        tablet_id: TabletId,
        index_id: IndexRef,
        indexed_fields: IndexedFields,
        cursor: Option<CursorPosition>,
    ) {
        let mut cursor = TableScanCursor { index_key: cursor };

        // skipped_keys are keys of documents that were modified after
        // snapshot_ts but before the index key was walked over.
        // Such documents must be
        // (a) modified/deleted after snapshot_ts but before new_end_ts.
        // (b) have key > cursor.
        // We insert skipped documents into future pages of the index walk when we get
        // to them.
        let mut skipped_keys = IterationDocuments::default();
        // observed_ids is the set of document IDs in the table between
        // `(snapshot_ts, end_ts]`, and also corresponds to all the documents
        // that may have been inserted into `skipped_keys` (if present in the
        // snapshot & not already walked)
        let mut observed_ids: BTreeSet<InternalId> = BTreeSet::new();

        if let Some(buffered_documents) = self.buffered_documents.get(&tablet_id) {
            // We've already walked the document log and stored some document
            // timestamps for this table. Load those documents and prepopulate
            // `skipped_keys`.
            observed_ids.extend(buffered_documents.keys().copied());
            let mut revisions_at_snapshot = self
                .inner
                .load_revisions_at_snapshot_ts(stream::iter(buffered_documents.iter().filter_map(
                    |(&id, &timestamps)| {
                        timestamps.map(|ts| Ok((InternalDocumentId::new(tablet_id, id), ts)))
                    },
                )))
                .boxed(); // `boxed()` instead of `pin_mut!` works around https://github.com/rust-lang/rust/issues/96865
            while let Some(rev) = revisions_at_snapshot.try_next().await? {
                let index_key = rev.value.index_key(&indexed_fields).to_bytes();
                skipped_keys.insert(index_key, rev.ts, rev.value, rev.prev_ts);
            }
        } else {
            // As a special case, the very first table visited by a
            // `MultiTableIterator` is allowed to be any table, even if it
            // wasn't specified. This is just to support the single-table
            // iteration methods on `TableIterator`.
            anyhow::ensure!(
                self.inner.snapshot_ts == self.end_ts,
                "this MultiTableIterator has already advanced from {snapshot_ts} to {end_ts}, but \
                 it has no buffered documents for table {tablet_id}",
                snapshot_ts = self.inner.snapshot_ts,
                end_ts = self.end_ts
            );
        }

        loop {
            let pause_client = self.inner.runtime.pause_client();
            pause_client.wait("before_index_page").await;
            let page_start = cursor.index_key.clone();
            let IndexPage {
                documents,
                read_ts: new_end_ts,
                next_cursor,
                terminal_error,
            } = self.inner.fetch_page(index_id, tablet_id, &cursor).await?;
            cursor = next_cursor;
            anyhow::ensure!(*new_end_ts >= self.end_ts);
            let page_end = cursor
                .index_key
                .as_ref()
                .context("cursor after page should not be empty")?;
            // Filter out rows from the index scan that were modified after
            // snapshot_ts. Such documents will be found when walking the
            // documents log to generate skipped_keys.
            let page: BTreeMap<_, _> = documents
                .into_iter()
                .filter(|(_, rev)| rev.ts <= *self.inner.snapshot_ts)
                .map(|(index_key, LatestDocument { ts, value, prev_ts })| {
                    (
                        index_key,
                        (
                            ts,
                            IterationDocument::Full {
                                value,
                                prev_ts,
                                source: SnapshotSource::Page,
                            },
                        ),
                    )
                })
                .collect();

            // 2. Find any keys for documents that were skipped by this
            // page or will be skipped by future pages.
            // These documents are returned with index keys and revisions as
            // they existed at snapshot_ts.
            self.inner
                .fetch_skipped_keys(
                    tablet_id,
                    &indexed_fields,
                    page_start.as_ref(),
                    *self.end_ts,
                    new_end_ts,
                    &mut skipped_keys,
                    &mut observed_ids,
                    &mut self.buffered_documents,
                )
                .await?;
            if let Some((first_skipped_key, _)) = skipped_keys.iter().next() {
                // Check all skipped ids are after the old cursor,
                // which ensures the yielded output is in index key order.
                anyhow::ensure!(!cursor_has_walked(page_start.as_ref(), first_skipped_key));
            }
            self.end_ts = new_end_ts;
            // Extract the documents from skipped_keys that should be returned in
            // the current page.
            let page_skipped_keys = {
                let mut page_skipped_keys = BTreeMap::new();
                while let Some(first_skipped_key) = skipped_keys.keys().next()
                    && cursor_has_walked(Some(page_end), first_skipped_key)
                {
                    let (key, value) = skipped_keys
                        .remove(&first_skipped_key.clone())
                        .context("skipped_keys should be nonempty")?;
                    page_skipped_keys.insert(key, value);
                }
                page_skipped_keys
            };
            // Merge index walk and skipped keys into BTreeMap, which sorts by index key.
            let merged_page =
                IterationDocuments::new(page_skipped_keys.into_iter().chain(page).collect());

            // Sanity check output.
            let all_ids: BTreeSet<_> = merged_page
                .values()
                .map(|(_, doc)| doc.internal_id())
                .collect();
            anyhow::ensure!(
                all_ids.len() == merged_page.len(),
                "duplicate id in table iterator for index {index_id:?}"
            );
            anyhow::ensure!(
                merged_page
                    .values()
                    .all(|(ts, _)| *ts <= *self.inner.snapshot_ts),
                "document after snapshot in table iterator for index {index_id:?}"
            );
            anyhow::ensure!(
                merged_page.keys().all(|key| {
                    !cursor_has_walked(page_start.as_ref(), key)
                        && cursor_has_walked(Some(page_end), key)
                }),
                "document outside page in table iterator for index {index_id:?}"
            );

            let mut merged_page_docs = self.inner.reload_revisions_at_snapshot_ts(merged_page);
            while let Some((source, key, rev)) = merged_page_docs.try_next().await? {
                // The caller will likely consume the documents in a CPU-intensive loop,
                // and `merged_page_docs.try_next().await` will often be Ready
                // immediately, so it won't yield.
                // Make sure we yield to not starve other tokio tasks.
                tokio::task::consume_budget().await;

                yield (source, key, rev);
            }
            if let Some(error) = terminal_error {
                Err(error)?;
            }
            if matches!(page_end, CursorPosition::End) {
                // If we are done, all skipped_keys would be put in this final page.
                anyhow::ensure!(skipped_keys.is_empty());
                break;
            }
        }
    }
}

impl<RT: Runtime> TableIteratorInner<RT> {
    /// A document may be skipped if:
    /// 1. it is in the correct table
    /// 2. at the snapshot, it had a key higher than what we've walked so far
    /// 3. it was modified after the snapshot but before we walked its key
    /// range.
    #[fastrace::trace(properties = {"start_ts": "{start_ts}", "end_ts": "{end_ts}"})]
    async fn fetch_skipped_keys(
        &self,
        tablet_id: TabletId,
        indexed_fields: &IndexedFields,
        lower_bound: Option<&CursorPosition>,
        start_ts: Timestamp,
        end_ts: RepeatableTimestamp,
        output: &mut IterationDocuments,
        observed_ids: &mut BTreeSet<InternalId>,
        buffered_documents: &mut BufferedDocumentMetadata,
    ) -> anyhow::Result<()> {
        let skipped_revs = self.walk_document_log(
            tablet_id,
            start_ts,
            end_ts,
            observed_ids,
            buffered_documents,
        );
        pin_mut!(skipped_revs);
        let revisions_at_snapshot = self.load_revisions_at_snapshot_ts(skipped_revs);
        pin_mut!(revisions_at_snapshot);
        while let Some(rev) = revisions_at_snapshot.try_next().await? {
            let index_key = rev.value.index_key(indexed_fields).to_bytes();
            if !cursor_has_walked(lower_bound, &index_key) {
                output.insert(index_key, rev.ts, rev.value, rev.prev_ts);
            }
        }
        Ok(())
    }

    #[try_stream(ok = (InternalDocumentId, PrevTs), error = anyhow::Error)]
    async fn walk_document_log<'a>(
        &'a self,
        tablet_id: TabletId,
        start_ts: Timestamp,
        end_ts: RepeatableTimestamp,
        observed_ids: &'a mut BTreeSet<InternalId>,
        buffered_documents: &'a mut BufferedDocumentMetadata,
    ) {
        let reader = self.persistence.clone();
        let repeatable_persistence =
            RepeatablePersistence::new(reader, end_ts, self.retention_validator.clone());
        // TODO: don't fetch document contents from the database
        let documents = repeatable_persistence
            .load_documents(TimestampRange::new(start_ts.succ()?..=*end_ts), Order::Asc);
        pin_mut!(documents);
        while let Some(entry) = documents.try_next().await? {
            if let Some(buffer) = buffered_documents.get_mut(&entry.id.table()) {
                // Don't overwrite any existing entry at `id`
                buffer
                    .entry(entry.id.internal_id())
                    .or_insert(entry.prev_ts.map(|prev_ts| PrevTs { prev_ts }));
            }

            if entry.id.table() == tablet_id {
                // only yield if this is the first time we have seen this ID
                if observed_ids.insert(entry.id.internal_id()) {
                    // If prev_ts is None, we still add to `observed_ids` to
                    // ignore future log entries with this `id`
                    if let Some(prev_ts) = entry.prev_ts {
                        yield (entry.id, PrevTs { prev_ts });
                    }
                }
            }
        }
    }

    async fn fetch_page(
        &mut self,
        index_id: IndexRef,
        tablet_id: TabletId,
        cursor: &TableScanCursor,
    ) -> anyhow::Result<IndexPage> {
        fetch_page(
            &self.runtime,
            &self.persistence,
            &self.retention_validator,
            &mut self.page_size,
            self.index_scan_shadow_percent,
            self.snapshot_ts,
            None,
            index_id,
            tablet_id,
            cursor,
        )
        .await
    }

    /// Load the revisions of documents visible at `self.snapshot_ts`.
    /// Documents are yielded in the same order as input, skipping documents
    /// that didn't exist at the snapshot. Input ids must be unique.
    #[try_stream(ok = LatestDocument, error = anyhow::Error)]
    async fn load_revisions_at_snapshot_ts<'a>(
        &'a self,
        ids: impl Stream<Item = anyhow::Result<(InternalDocumentId, PrevTs)>> + 'a,
    ) {
        let repeatable_persistence = RepeatablePersistence::new(
            self.persistence.clone(),
            self.snapshot_ts,
            self.retention_validator.clone(),
        );

        // Note even though `previous_revisions` can paginate internally, we don't want
        // to hold the entire result set in memory, because documents can be large.
        let id_chunks = ids.try_chunks2(self.page_size.configured);
        pin_mut!(id_chunks);

        let snapshot_ts_succ = self.snapshot_ts.succ()?;
        let make_query =
            |&(id, PrevTs { prev_ts }): &(InternalDocumentId, PrevTs)| DocumentPrevTsQuery {
                id,
                // HAX: we do not remember the `ts` of the original row that this
                // query came from. However, `snapshot_ts_succ` is correct for the
                // purposes of the retention validator since `prev_ts` was latest as of
                // `snapshot_ts`.
                ts: snapshot_ts_succ,
                prev_ts,
            };

        while let Some(chunk) = id_chunks.try_next().await? {
            for q in &chunk {
                anyhow::ensure!(
                    snapshot_ts_succ > q.1.prev_ts,
                    "Querying a prev_ts {prev_ts} that does not lie within the snapshot \
                     {snapshot_ts}",
                    prev_ts = q.1.prev_ts,
                    snapshot_ts = self.snapshot_ts
                );
            }
            let ids_to_load = chunk.iter().map(make_query).collect();
            let mut old_revisions = repeatable_persistence
                .previous_revisions_of_documents(ids_to_load)
                .await?;
            // Yield in the same order as the input
            for q in chunk {
                let DocumentLogEntry {
                    ts, value, prev_ts, ..
                } = old_revisions
                    .remove(&make_query(&q))
                    .with_context(|| format!("Missing revision at snapshot: {q:?}"))?;
                let Some(value) = value else { continue };
                yield LatestDocument { ts, value, prev_ts };
            }
            anyhow::ensure!(
                old_revisions.is_empty(),
                "logic error: unfetched results remain in old_revisions"
            );
        }
    }

    #[try_stream(boxed, ok = (IndexKeyBytes, LatestDocument), error = anyhow::Error)]
    async fn load_index_entries_at_snapshot_ts(
        &self,
        entries: Vec<(InternalDocumentId, Timestamp, IndexKeyBytes)>,
    ) {
        let ids: Vec<_> = entries
            .iter()
            .map(|&(id, ts, _)| (id, PrevTs { prev_ts: ts }))
            .collect();
        let mut key_by_id: BTreeMap<_, _> =
            entries.into_iter().map(|(id, _, key)| (id, key)).collect();
        let revisions = self.load_revisions_at_snapshot_ts(stream::iter(ids.into_iter().map(Ok)));
        pin_mut!(revisions);
        while let Some(rev) = revisions.try_next().await? {
            let key = key_by_id
                .remove(&rev.value.id_with_table_id())
                .context("key_by_id missing")?;
            yield (key, rev);
        }
    }

    /// Like `load_revisions_at_snapshot_ts` but doesn't need to fetch
    /// if the IterationDocument has the Full document.
    #[try_stream(boxed, ok = SnapshotIndexEntry, error = anyhow::Error)]
    async fn reload_revisions_at_snapshot_ts(&self, documents: IterationDocuments) {
        let mut current_batch = Vec::new();
        for (key, (ts, doc)) in documents.into_iter() {
            match doc {
                IterationDocument::Full {
                    value,
                    prev_ts,
                    source,
                } => {
                    let mut flush = self.load_index_entries_at_snapshot_ts(current_batch);
                    while let Some((key, rev)) = flush.try_next().await? {
                        yield (SnapshotSource::Log, key, rev);
                    }
                    current_batch = Vec::new();
                    yield (source, key, LatestDocument { ts, value, prev_ts });
                },
                IterationDocument::Id(id) => {
                    current_batch.push((id, ts, key));
                },
            }
        }
        let mut flush = self.load_index_entries_at_snapshot_ts(current_batch);
        while let Some((key, rev)) = flush.try_next().await? {
            yield (SnapshotSource::Log, key, rev);
        }
    }
}

#[derive(Debug)]
enum IterationDocument {
    Full {
        value: ResolvedDocument,
        prev_ts: Option<Timestamp>,
        source: SnapshotSource,
    },
    Id(InternalDocumentId),
}

impl IterationDocument {
    fn internal_id(&self) -> InternalId {
        match self {
            Self::Full { value, .. } => value.internal_id(),
            Self::Id(id) => id.internal_id(),
        }
    }
}

/// To avoid storing too many documents in memory, we evict the document values,
/// leaving only the IDs.
#[derive(Default, Debug)]
struct IterationDocuments {
    count_full: usize,
    docs: BTreeMap<IndexKeyBytes, (Timestamp, IterationDocument)>,
}

impl IterationDocuments {
    fn new(docs: BTreeMap<IndexKeyBytes, (Timestamp, IterationDocument)>) -> Self {
        Self {
            count_full: docs
                .values()
                .filter(|(_, doc)| matches!(doc, IterationDocument::Full { .. }))
                .count(),
            docs,
        }
    }

    fn insert(
        &mut self,
        index_key: IndexKeyBytes,
        ts: Timestamp,
        doc: ResolvedDocument,
        prev_ts: Option<Timestamp>,
    ) {
        if self.count_full < *DOCUMENTS_IN_MEMORY {
            self.docs.insert(
                index_key,
                (
                    ts,
                    IterationDocument::Full {
                        value: doc,
                        prev_ts,
                        source: SnapshotSource::Log,
                    },
                ),
            );
            self.count_full += 1;
        } else {
            self.docs.insert(
                index_key,
                (ts, IterationDocument::Id(doc.id_with_table_id())),
            );
        }
    }

    fn remove(
        &mut self,
        index_key: &IndexKeyBytes,
    ) -> Option<(IndexKeyBytes, (Timestamp, IterationDocument))> {
        let removed = self.docs.remove_entry(index_key);
        if let Some((_, (_, IterationDocument::Full { .. }))) = &removed {
            self.count_full -= 1;
        }
        removed
    }
}

impl IntoIterator for IterationDocuments {
    type IntoIter =
        <BTreeMap<IndexKeyBytes, (Timestamp, IterationDocument)> as IntoIterator>::IntoIter;
    type Item = (IndexKeyBytes, (Timestamp, IterationDocument));

    fn into_iter(self) -> Self::IntoIter {
        self.docs.into_iter()
    }
}

impl Deref for IterationDocuments {
    type Target = BTreeMap<IndexKeyBytes, (Timestamp, IterationDocument)>;

    fn deref(&self) -> &Self::Target {
        &self.docs
    }
}

struct IndexPage {
    documents: Vec<(IndexKeyBytes, LatestDocument)>,
    read_ts: RepeatableTimestamp,
    next_cursor: TableScanCursor,
    terminal_error: Option<anyhow::Error>,
}

/// Read one page of `index_id` in `tablet_id` after `cursor`, and return the
/// page with the repeatable timestamp it was read at and the cursor after it.
///
/// Each page is read at `max(min_ts, new_static_repeatable_recent())`, which
/// satisfies every constraint on a walk's page timestamps:
///
/// 1. each page is >= `min_ts`;
/// 2. successive pages are weakly monotonic, since `min_ts` never changes and
///    `new_static_repeatable_recent` only moves forward;
/// 3. each page is repeatable, as the max of repeatable timestamps;
/// 4. each page is within retention, since `new_static_repeatable_recent` is.
///
/// A `latest_ts_source` replaces `new_static_repeatable_recent` and must
/// satisfy the same properties (see [`LatestTsSource`]).
///
/// Reads that fall out of retention are retried at a fresh timestamp up to
/// `TABLE_ITERATOR_MAX_RETRIES` times. Timeouts are retried at the same cursor
/// after a backoff, halving `page_size` each time, then up to
/// `TABLE_ITERATOR_MAX_RETRIES` times at size 1.
#[fastrace::trace]
async fn fetch_page<RT: Runtime>(
    runtime: &RT,
    persistence: &Arc<dyn PersistenceReader>,
    retention_validator: &Arc<dyn RetentionValidator>,
    page_size: &mut AdaptivePageSize,
    index_scan_shadow_percent: u8,
    min_ts: RepeatableTimestamp,
    latest_ts_source: Option<&LatestTsSource>,
    index_id: IndexRef,
    tablet_id: TabletId,
    cursor: &TableScanCursor,
) -> anyhow::Result<IndexPage> {
    // An empty page never advances the cursor, so a zero page size would loop
    // forever.
    anyhow::ensure!(
        page_size.current > 0,
        "table iterator page size must be positive"
    );
    let mut backoff = Backoff::new(
        *TABLE_ITERATOR_TIMEOUT_INITIAL_BACKOFF,
        *TABLE_ITERATOR_TIMEOUT_MAX_BACKOFF,
    );
    let mut out_of_retention_retries = 0;
    let mut timeouts_at_min_page_size = 0;
    'retry: for attempt in 0.. {
        let size = page_size.current;
        let recent_ts = {
            let _timer = page_timer("ts");
            match latest_ts_source {
                Some(source) => source(),
                None => new_static_repeatable_recent(persistence.as_ref()).await?,
            }
        };
        let ts = cmp::max(min_ts, recent_ts);
        let repeatable_persistence =
            RepeatablePersistence::new(persistence.clone(), ts, retention_validator.clone());
        let reader = repeatable_persistence.read_snapshot(ts)?;
        let stream = attribute_index_scan(
            INDEX_SCAN_SHADOW_PERCENT.sync_scope(index_scan_shadow_percent, || {
                reader.index_scan(index_id, tablet_id, &cursor.interval(), Order::Asc, size)
            }),
            IndexScanCaller::TableIterator,
            IndexScanKind::Unknown,
            None,
        );
        let scan_timer = page_timer("scan");
        let stream = stream.take(size);
        pin_mut!(stream);
        let mut documents = Vec::new();
        let mut terminal_error = None;
        while let Some(result) = stream.next().await {
            match result {
                Ok(document) => documents.push(document),
                Err(error) if error.is::<IndexPrefixBufferLimit>() && !documents.is_empty() => {
                    terminal_error = Some(error);
                    break;
                },
                Err(error)
                    if error.is_out_of_retention()
                        && out_of_retention_retries < *TABLE_ITERATOR_MAX_RETRIES =>
                {
                    out_of_retention_retries += 1;
                    tracing::warn!("TableIterator hit retriable error {error}, retrying...");
                    continue 'retry;
                },
                Err(error) if error.is::<DatabaseTimeoutError>() => {
                    if let Some(new_size) =
                        page_size.shrink(persistence.max_index_scan_query_rows())
                    {
                        log_page_size_reduction();
                        tracing::warn!(
                            "TableIterator page read timed out on attempt {attempt}, reducing \
                             page size from {size} to {new_size}: {error}"
                        );
                    } else if timeouts_at_min_page_size < *TABLE_ITERATOR_MAX_RETRIES {
                        timeouts_at_min_page_size += 1;
                        tracing::warn!(
                            "TableIterator page read timed out on attempt {attempt} at page size \
                             {size}, retrying: {error}"
                        );
                    } else {
                        return Err(error);
                    }
                    let delay = backoff.fail(&mut runtime.rng());
                    runtime.wait(delay).await;
                    continue 'retry;
                },
                Err(error) => return Err(error),
            }
        }
        drop(scan_timer);
        log_page_size(size);
        let mut next_cursor = cursor.clone();
        if documents.len() < size && terminal_error.is_none() {
            next_cursor.advance(CursorPosition::End)?;
        } else {
            if terminal_error.is_none() {
                page_size.record_full_page();
            }
            if let Some((index_key, ..)) = documents.last() {
                next_cursor.advance(CursorPosition::After(index_key.clone()))?;
            }
        }
        return Ok(IndexPage {
            documents,
            read_ts: ts,
            next_cursor,
            terminal_error,
        });
    }
    unreachable!()
}

#[derive(Debug)]
struct AdaptivePageSize {
    configured: usize,
    current: usize,
    full_pages: u32,
}

impl AdaptivePageSize {
    fn new(configured: usize) -> Self {
        Self {
            configured,
            current: configured,
            full_pages: 0,
        }
    }

    /// Returns the halved size, or `None` at 1. Halves from `max_query_rows`
    /// if smaller: a larger page is read in queries of that many rows anyway.
    fn shrink(&mut self, max_query_rows: Option<usize>) -> Option<usize> {
        self.full_pages = 0;
        if self.current <= 1 {
            return None;
        }
        let query_rows = max_query_rows.map_or(self.current, |rows| self.current.min(rows));
        self.current = cmp::max(query_rows / 2, 1);
        Some(self.current)
    }

    fn record_full_page(&mut self) {
        self.full_pages += 1;
        if self.full_pages >= *TABLE_ITERATOR_PAGE_SIZE_GROWTH_FULL_PAGES {
            self.full_pages = 0;
            self.current = cmp::min(self.current.saturating_mul(2), self.configured);
        }
    }
}
