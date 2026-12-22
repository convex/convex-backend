//! V6 index scans over deployment-scoped documents.
use std::{
    collections::HashMap,
    ops::Bound,
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use common::{
    cover,
    errors::report_error,
    index::{
        IndexKeyBytes,
        MAX_INDEX_KEY_PREFIX_LEN,
    },
    interval::Interval,
    knobs::{
        MYSQL_INDEX_SCAN_CONCURRENCY,
        MYSQL_INDEX_SCAN_MIN_ROWS_PER_WORKER,
        MYSQL_MAX_QUERY_BATCH_SIZE,
        MYSQL_MAX_QUERY_DYNAMIC_BATCH_SIZE,
        MYSQL_MIN_QUERY_BATCH_SIZE,
    },
    persistence::{
        LatestDocument,
        RetentionValidator,
    },
    query::Order,
    runtime::Runtime,
    types::{
        IndexRef,
        PersistenceIndexId,
        Timestamp,
    },
    value::{
        InternalDocumentId,
        InternalId,
        TabletId,
    },
};
use errors::ErrorMetadata;
use futures::{
    stream,
    Stream,
    StreamExt,
    TryStreamExt,
};
use futures_async_stream::try_stream_block;
use mysql_async::{
    Row,
    Value,
};

use super::{
    column,
    documents,
    persistence::PublishedBucketBounds,
    sql::{
        self,
        IndexQueryType,
        LogBucket,
        LogBucketBounds,
    },
    PersistenceDeploymentId,
};
use crate::{
    chunks::smart_chunks,
    connection::is_no_such_table_error,
    document_encoding,
    metrics::{
        self,
        PointReadOutcome,
    },
    ConvexMySqlPool,
    EncodedIndexDocument,
    IndexPrefixBuffer,
};

/// A persisted index row refers to a missing or deleted document revision.
#[derive(Debug, thiserror::Error)]
#[error("dangling index reference")]
pub(crate) struct DanglingIndexReference;

pub(crate) struct IndexReader<'a, RT: Runtime> {
    pub(super) published: &'a PublishedBucketBounds,
    pub(crate) pool: &'a ConvexMySqlPool<RT>,
    pub(crate) db_name: &'a str,
    pub(crate) deployment_id: PersistenceDeploymentId,
}

struct FetchedRevision {
    document: EncodedIndexDocument,
    deleted: bool,
}

impl<'a, RT: Runtime> IndexReader<'a, RT> {
    pub(crate) fn scan(
        self,
        index: IndexRef,
        tablet_id: TabletId,
        read_timestamp: Timestamp,
        interval: Interval,
        order: Order,
        size_hint: usize,
        shadow_percent: u8,
        retention_validator: Arc<dyn RetentionValidator>,
    ) -> impl Stream<Item = anyhow::Result<(IndexKeyBytes, LatestDocument)>> + 'a {
        try_stream_block!({
            retention_validator.optimistic_validate_snapshot(read_timestamp)?;
            let _timer = metrics::query_index_timer(self.pool.cluster_name());
            let mut stats = metrics::QueryIndexStats::new(self.pool.cluster_name());
            let (mut lower, mut upper) = sql::to_sql_bounds(interval.clone());
            let snapshot_bucket = LogBucket::from_successor_ts(read_timestamp);
            let persistence_index_id = index.persistence_index_id().with_context(|| {
                format!(
                    "MySQL V6 requires a persistence index ID to read index {}",
                    index.id()
                )
            })?;
            // A singleton interval holds at most this key, so a visible entry is
            // the whole result.
            if let Some(key) = interval.is_singleton()
                && let Some(document) = self
                    .point_read(
                        persistence_index_id,
                        tablet_id,
                        read_timestamp,
                        key,
                        &mut stats,
                    )
                    .await?
            {
                retention_validator
                    .validate_snapshot(read_timestamp)
                    .await?;
                yield (IndexKeyBytes(key.to_vec()), document);
                return Ok(());
            }
            // The size hint makes the common case one query. Later pages grow to
            // correct for tombstones, long prefixes and a wrong hint.
            let mut page_size =
                size_hint.clamp(*MYSQL_MIN_QUERY_BATCH_SIZE, *MYSQL_MAX_QUERY_BATCH_SIZE);
            let mut buffered_prefix = None;
            let mut buffered = IndexPrefixBuffer::default();
            let mut refreshed = false;
            loop {
                let concurrency = index_scan_concurrency(page_size);
                let query_type = if concurrency > 1 && shadow_percent == 0 {
                    IndexQueryType::IndexOnly
                } else {
                    IndexQueryType::JoinDocuments
                };
                let mut connection = self.pool.acquire("v6_index_scan", self.db_name).await?;
                let queried_bounds = self.published.load()?;
                let buckets = queried_bounds.covering(snapshot_bucket);
                let prepare_timer =
                    metrics::query_index_sql_prepare_timer(self.pool.cluster_name());
                let page_query = |query_type| {
                    sql::index_query(
                        self.deployment_id,
                        persistence_index_id,
                        read_timestamp,
                        lower.clone(),
                        upper.clone(),
                        order,
                        page_size,
                        &buckets,
                        query_type,
                    )
                };
                let (query, params) = page_query(query_type);
                prepare_timer.finish();
                let execute_timer =
                    metrics::query_index_sql_execute_timer(self.pool.cluster_name());
                stats.sql_statements += 1;
                let mut rows = match connection
                    .query_collect(&query, params, page_size, Ok)
                    .await
                {
                    Ok(rows) => rows,
                    // A stale cached floor can name a bucket maintenance has since
                    // dropped. Refresh once; a repeated failure propagates to the caller.
                    Err(ref error) if is_no_such_table_error(error) && !refreshed => {
                        stats.sql_statements += 1;
                        self.published.refresh(&mut connection).await?;
                        refreshed = true;
                        continue;
                    },
                    Err(error) => return Err(error),
                };
                execute_timer.finish();
                refreshed = false;
                // The page and bounds share an InnoDB read view. Writers observe
                // publication before displacing an entry, so visible displacements
                // fall within these bounds; earlier views retain the entry in
                // `indexes_latest`. Retry if the query omitted a published bucket.
                let state = rows
                    .first()
                    .context("V6 index page is missing its state row")?;
                let created_through_ts: i64 = state.get_opt(9).context("row[9]")??;
                let oldest_kept_ts: i64 = state.get_opt(10).context("row[10]")??;
                self.published.observe(created_through_ts, oldest_kept_ts);
                let bounds = LogBucketBounds::from_state(created_through_ts, oldest_kept_ts)?;
                // Both bucket ranges are contiguous. Only a newer upper endpoint can
                // add a required bucket.
                if bounds.covering(snapshot_bucket).last() > buckets.last() {
                    continue;
                }
                if column::maybe_bytes(state, 1)?.is_none() {
                    rows.clear();
                }
                // Check after reading the page to include concurrent displacements.
                // Below the floor, any later commit may have displaced a revision
                // into an omitted bucket. `write` requires a document revision for
                // every displacement, so the documents table provides this check
                // even after the bucket is dropped.
                //
                // A lagging replica can expose a floor older than the cached
                // floor used to select this page's buckets.
                let floor = bounds.floor.max(queried_bounds.floor);
                if snapshot_bucket < floor {
                    stats.sql_statements += 1;
                    // The check must use the page's session: a replacement
                    // connection could read from a more lagging replica.
                    let displaced_since_snapshot = connection
                        .query_optional_without_retries(
                            sql::HAS_COMMIT_BETWEEN,
                            vec![
                                self.deployment_id.into(),
                                Value::Int(i64::from(read_timestamp)),
                                Value::Int(i64::from(floor.start_ts()?)),
                            ],
                        )
                        .await?
                        .is_some();
                    if displaced_since_snapshot {
                        cover!(super::coverage::OUT_OF_RETENTION);
                        return Err(out_of_retention_error(
                            read_timestamp,
                            format!(
                                "a later commit displaced revisions into a log bucket below the \
                                 maintenance floor {}",
                                floor.value()
                            ),
                        ));
                    }
                }
                drop(connection);
                let retention_validate_timer =
                    metrics::retention_validate_timer(self.pool.cluster_name());
                retention_validator
                    .validate_snapshot(read_timestamp)
                    .await?;
                retention_validate_timer.finish();
                if concurrency > 1
                    && shadow_percent > 0
                    && rand::random_range(0..100) < shadow_percent
                {
                    // Compare while the authoritative page is still buffered, with no
                    // queued shadow work and at most one shadow page per pool.
                    let outcome = if snapshot_bucket >= floor
                        && let Ok(_permit) = self.pool.index_scan_shadow.try_acquire()
                    {
                        let shadow = async {
                            let (query, params) = page_query(IndexQueryType::IndexOnly);
                            let mut connection = self
                                .pool
                                .acquire("v6_index_scan_shadow", self.db_name)
                                .await?;
                            stats.sql_statements += 1;
                            let mut pointers = connection
                                .query_collect(&query, params, page_size, Ok)
                                .await?;
                            drop(connection);
                            let state = pointers.first().context("Missing V6 shadow page state")?;
                            // A changed maintenance view can invalidate the shared bucket list.
                            if state.get_opt::<i64, _>(9).context("row[9]")?? != created_through_ts
                                || state.get_opt::<i64, _>(10).context("row[10]")??
                                    != oldest_kept_ts
                            {
                                return Ok(None);
                            }
                            if column::maybe_bytes(state, 1)?.is_none() {
                                pointers.clear();
                            }
                            let revisions = self
                                .fetch_documents(&pointers, concurrency, &mut stats)
                                .await?;
                            retention_validator
                                .validate_snapshot(read_timestamp)
                                .await?;
                            anyhow::Ok(Some((
                                first_shadow_difference(&rows, &pointers, &revisions)?,
                                pointers.len(),
                            )))
                        };
                        match tokio::time::timeout(Duration::from_secs(1), shadow).await {
                            Ok(Ok(Some((Some(position), split_count)))) => {
                                let bound_prefix_len = |bound: &Bound<sql::SqlKey>| {
                                    bound.as_ref().map(|key| key.prefix.len())
                                };
                                let mut error = anyhow::anyhow!(
                                    "MySQL V6 index shadow mismatch: cluster={}, deployment={:?}, \
                                     tablet={tablet_id}, persistence_index_id={}, \
                                     snapshot={read_timestamp}, order={order:?}, \
                                     limit={page_size}, lower_prefix_len={:?}, \
                                     upper_prefix_len={:?}, join_count={}, \
                                     split_count={split_count}, first_difference={position}",
                                    self.pool.cluster_name(),
                                    self.deployment_id,
                                    persistence_index_id.value(),
                                    bound_prefix_len(&lower),
                                    bound_prefix_len(&upper),
                                    rows.len(),
                                );
                                report_error(&mut error).await;
                                "mismatch"
                            },
                            Ok(Ok(Some((None, _)))) => "match",
                            Ok(Ok(None)) => "skipped",
                            Ok(Err(_)) => "error",
                            Err(_) => "timeout",
                        }
                    } else {
                        "skipped"
                    };
                    metrics::MYSQL_V6_INDEX_SHADOW_PAGES_TOTAL
                        .with_label_values(&[self.pool.cluster_name(), outcome])
                        .inc();
                }
                let documents = match query_type {
                    IndexQueryType::JoinDocuments => None,
                    IndexQueryType::IndexOnly => {
                        let execute_timer =
                            metrics::query_index_sql_execute_timer(self.pool.cluster_name());
                        let documents =
                            self.fetch_documents(&rows, concurrency, &mut stats).await?;
                        execute_timer.finish();
                        let retention_validate_timer =
                            metrics::retention_validate_timer(self.pool.cluster_name());
                        retention_validator
                            .validate_snapshot(read_timestamp)
                            .await?;
                        retention_validate_timer.finish();
                        Some(documents)
                    },
                };
                let rows_loaded = rows.len();
                let mut cursor = None;
                for mut row in rows {
                    stats.rows_read += 1;
                    let prefix = column::bytes(&row, 1)?.to_vec();
                    let suffix_hash = column::bytes(&row, 2)?.to_vec();
                    cursor = Some(sql::SqlKey {
                        prefix: prefix.clone(),
                        suffix_hash,
                    });
                    if buffered_prefix.as_ref().is_some_and(|p| p != &prefix) {
                        for (key, document) in buffered.drain_sorted(order) {
                            let document =
                                decode_index_document(persistence_index_id, key.len(), document)?;
                            yield (key, document);
                        }
                    }
                    buffered_prefix = Some(prefix.clone());
                    // A prefix shorter than the limit is the whole key, so no other
                    // row can share it: yield now instead of reading the next page
                    // to find where this prefix's run ends.
                    let complete_key = prefix.len() < MAX_INDEX_KEY_PREFIX_LEN;

                    let mut key = prefix;
                    if let Some(suffix) = column::maybe_bytes(&row, 3)? {
                        cover!(super::coverage::LONG_KEY_SUFFIX);
                        key.extend_from_slice(suffix);
                    }
                    let key = IndexKeyBytes(key);
                    let key_len = key.len();
                    if !interval.contains(&key) {
                        stats.rows_skipped_out_of_range += 1;
                        continue;
                    }
                    let ts: i64 = row.get_opt(4).context("row[4]")??;
                    let ts = Timestamp::try_from(ts)?;
                    let table_id = TabletId(InternalId::try_from(column::bytes(&row, 5)?)?);
                    anyhow::ensure!(table_id == tablet_id);
                    let document = match query_type {
                        IndexQueryType::IndexOnly => {
                            let documents = documents
                                .as_ref()
                                .context("Index-only page requires separately fetched documents")?;
                            let id = InternalDocumentId::new(
                                table_id,
                                InternalId::try_from(column::bytes(&row, 6)?)?,
                            );
                            let revision = documents
                                .get(&(id, ts))
                                .context(DanglingIndexReference)
                                .with_context(|| {
                                    format!(
                                        "Dangling index reference: persistence_index_id={}, \
                                         document_id={id}, ts={ts}, key_len={key_len}",
                                        persistence_index_id.value()
                                    )
                                })?;
                            (!revision.deleted)
                                .then_some(&revision.document)
                                .context(DanglingIndexReference)
                                .with_context(|| {
                                    format!(
                                        "Index reference to deleted document: \
                                         persistence_index_id={}, document_id={id}, ts={ts}, \
                                         key_len={key_len}",
                                        persistence_index_id.value()
                                    )
                                })?
                                .clone()
                        },
                        IndexQueryType::JoinDocuments => {
                            anyhow::ensure!(
                                documents.is_none(),
                                "Unexpected separately fetched documents for joined index query"
                            );
                            joined_document(
                                &mut row,
                                7,
                                persistence_index_id,
                                table_id,
                                key_len,
                                ts,
                            )?
                        },
                    };
                    if complete_key {
                        buffered_prefix = None;
                        let document =
                            decode_index_document(persistence_index_id, key_len, document)?;
                        stats.rows_returned += 1;
                        stats.max_rows_buffered = stats.max_rows_buffered.max(1);
                        yield (key, document);
                    } else {
                        buffered.push(key, document)?;
                        stats.rows_returned += 1;
                        stats.max_rows_buffered = stats.max_rows_buffered.max(buffered.rows.len());
                    }
                }
                if rows_loaded < page_size {
                    break;
                }
                let cursor = cursor.context("full V6 index page has no cursor")?;
                cover!(super::coverage::SCAN_RESUMED);
                match order {
                    Order::Asc => lower = Bound::Excluded(cursor),
                    Order::Desc => upper = Bound::Excluded(cursor),
                }
                if page_size < *MYSQL_MAX_QUERY_DYNAMIC_BATCH_SIZE {
                    page_size = (page_size * 2).min(*MYSQL_MAX_QUERY_DYNAMIC_BATCH_SIZE);
                }
            }
            for (key, document) in buffered.drain_sorted(order) {
                let document = decode_index_document(persistence_index_id, key.len(), document)?;
                yield (key, document);
            }
        })
    }

    /// Reads `key`'s `indexes_latest` entry, returning its document if the
    /// entry is visible at `read_timestamp`. Otherwise the revision visible at
    /// the snapshot, if any, is in a log bucket, which only the full index
    /// query reads.
    async fn point_read(
        &self,
        index_id: PersistenceIndexId,
        tablet_id: TabletId,
        read_timestamp: Timestamp,
        key: &[u8],
        stats: &mut metrics::QueryIndexStats<'_>,
    ) -> anyhow::Result<Option<LatestDocument>> {
        let (query, params) = sql::point_query(
            self.deployment_id,
            index_id,
            &sql::IndexKey::from_key(key.to_vec()),
        );
        let mut connection = self.pool.acquire("v6_point_read", self.db_name).await?;
        let execute_timer = metrics::query_index_sql_execute_timer(self.pool.cluster_name());
        stats.sql_statements += 1;
        let row = connection.query_optional(&query, params).await?;
        execute_timer.finish();
        let Some(mut row) = row else {
            cover!(super::coverage::POINT_READ_MISSING);
            metrics::log_v6_point_read(self.pool.cluster_name(), PointReadOutcome::Missing);
            return Ok(None);
        };
        let ts: i64 = row.get_opt(0).context("row[0]")??;
        let ts = Timestamp::try_from(ts)?;
        if ts > read_timestamp {
            cover!(super::coverage::POINT_READ_NEWER);
            metrics::log_v6_point_read(self.pool.cluster_name(), PointReadOutcome::Newer);
            return Ok(None);
        }
        let table_id = TabletId(InternalId::try_from(column::bytes(&row, 1)?)?);
        anyhow::ensure!(table_id == tablet_id);
        let key_len = key.len();
        let document = joined_document(&mut row, 2, index_id, table_id, key_len, ts)?;
        let document = decode_index_document(index_id, key_len, document)?;
        stats.rows_read += 1;
        stats.rows_returned += 1;
        cover!(super::coverage::POINT_READ_HIT);
        metrics::log_v6_point_read(self.pool.cluster_name(), PointReadOutcome::Hit);
        Ok(Some(document))
    }

    async fn fetch_documents(
        &self,
        rows: &[mysql_async::Row],
        concurrency: usize,
        stats: &mut metrics::QueryIndexStats<'_>,
    ) -> anyhow::Result<HashMap<(InternalDocumentId, Timestamp), FetchedRevision>> {
        let pointers = rows
            .iter()
            .map(document_pointer)
            .collect::<anyhow::Result<Vec<_>>>()?;
        let queries: Vec<_> = smart_chunks(&pointers)
            .map(|chunk| self.fetch_document_revisions(chunk))
            .collect();
        stats.sql_statements += queries.len();
        let results: Vec<_> = stream::iter(queries)
            .buffer_unordered(concurrency)
            .try_collect()
            .await?;
        // Exact-revision SQL can reorder and deduplicate pointers. The captured
        // index page preserves their scan order, even if log buckets are dropped.
        Ok(results.into_iter().flatten().collect())
    }

    async fn fetch_document_revisions(
        &self,
        revisions: &[(InternalDocumentId, Timestamp)],
    ) -> anyhow::Result<Vec<((InternalDocumentId, Timestamp), FetchedRevision)>> {
        let mut params = vec![self.deployment_id.into()];
        for &(id, ts) in revisions {
            params.extend([
                Value::Bytes(id.table().0.into()),
                Value::Bytes(id.internal_id().into()),
                Value::Int(i64::from(ts)),
            ]);
        }
        let query = documents::exact_revision_chunk(revisions.len());
        let mut connection = self
            .pool
            .acquire("v6_index_scan_documents", self.db_name)
            .await?;
        connection
            .query_collect(&query, params, revisions.len(), |mut row| {
                let id = InternalId::try_from(column::bytes(&row, 0)?)?;
                let ts = Timestamp::try_from(row.get_opt::<i64, _>(1).context("row[1]")??)?;
                let tablet = TabletId(InternalId::try_from(column::bytes(&row, 2)?)?);
                let deleted: bool = row.get_opt(4).context("row[4]")??;
                let prev_ts: Option<i64> = row.get_opt(5).context("row[5]")??;
                let revision = FetchedRevision {
                    document: EncodedIndexDocument {
                        value: row.take_opt(3).context("row[3]")??,
                        tablet,
                        ts,
                        prev_ts: prev_ts.map(Timestamp::try_from).transpose()?,
                    },
                    deleted,
                };
                Ok(((InternalDocumentId::new(tablet, id), ts), revision))
            })
            .await
    }
}

fn document_pointer(row: &Row) -> anyhow::Result<(InternalDocumentId, Timestamp)> {
    let table = TabletId(InternalId::try_from(column::bytes(row, 5)?)?);
    let id = InternalId::try_from(column::bytes(row, 6)?)?;
    let ts = Timestamp::try_from(row.get_opt::<i64, _>(4).context("row[4]")??)?;
    Ok((InternalDocumentId::new(table, id), ts))
}

fn first_shadow_difference(
    joined: &[Row],
    pointers: &[Row],
    revisions: &HashMap<(InternalDocumentId, Timestamp), FetchedRevision>,
) -> anyhow::Result<Option<usize>> {
    for (position, (join, pointer)) in joined.iter().zip(pointers).enumerate() {
        if (0..7).any(|column| join.as_ref(column) != pointer.as_ref(column)) {
            return Ok(Some(position));
        }
        let value = column::maybe_bytes(join, 7)?;
        let prev_ts: Option<i64> = join.get_opt(8).context("row[8]")??;
        let same = match revisions.get(&document_pointer(pointer)?) {
            None => value.is_none() && prev_ts.is_none(),
            Some(FetchedRevision { document, deleted }) => {
                value == Some(document.value.as_slice())
                    && prev_ts == document.prev_ts.map(i64::from)
                    && (!deleted
                        || document_encoding::decode(&document.value, document.tablet)?.is_none())
            },
        };
        if !same {
            return Ok(Some(position));
        }
    }
    Ok((joined.len() != pointers.len()).then_some(joined.len().min(pointers.len())))
}

fn joined_document(
    row: &mut Row,
    json_value_col: usize,
    index_id: PersistenceIndexId,
    table_id: TabletId,
    key_len: usize,
    ts: Timestamp,
) -> anyhow::Result<EncodedIndexDocument> {
    let value: Option<Vec<u8>> = row
        .take_opt(json_value_col)
        .with_context(|| format!("row[{json_value_col}]"))??;
    let value = value.context(DanglingIndexReference).with_context(|| {
        format!(
            "Dangling index reference: persistence_index_id={}, tablet_id={table_id}, ts={ts}, \
             key_len={key_len}",
            index_id.value()
        )
    })?;
    let prev_ts_col = json_value_col + 1;
    let prev_ts: Option<i64> = row
        .get_opt(prev_ts_col)
        .with_context(|| format!("row[{prev_ts_col}]"))??;
    Ok(EncodedIndexDocument {
        tablet: table_id,
        ts,
        value,
        prev_ts: prev_ts.map(Timestamp::try_from).transpose()?,
    })
}

fn decode_index_document(
    index_id: PersistenceIndexId,
    key_len: usize,
    document: EncodedIndexDocument,
) -> anyhow::Result<LatestDocument> {
    let ts = document.ts;
    let tablet_id = document.tablet;
    document
        .decode()?
        .context(DanglingIndexReference)
        .with_context(|| {
            format!(
                "Index reference to deleted document: persistence_index_id={}, \
                 tablet_id={tablet_id}, ts={ts}, key_len={key_len}",
                index_id.value()
            )
        })
}

/// Parallel fetching adds a database round trip, so each worker needs enough
/// documents to amortize that latency. Small pages use the JOIN.
fn index_scan_concurrency(page_size: usize) -> usize {
    (*MYSQL_INDEX_SCAN_CONCURRENCY)
        .get()
        .min(page_size / (*MYSQL_INDEX_SCAN_MIN_ROWS_PER_WORKER).get())
        .max(1)
}

fn out_of_retention_error(read_timestamp: Timestamp, reason: String) -> anyhow::Error {
    anyhow::anyhow!(ErrorMetadata::out_of_retention()).context(format!(
        "V6 index snapshot {read_timestamp} is outside the retained log buckets: {reason}"
    ))
}
