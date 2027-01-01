use std::{
    collections::BTreeSet,
    sync::{
        atomic::{
            AtomicU64,
            Ordering,
        },
        Arc,
    },
};

use anyhow::Context;
use bytes::Bytes;
use common::{
    http::{
        fetch::FetchClient,
        HttpRequestStream,
        APPLICATION_JSON_CONTENT_TYPE,
    },
    log_streaming::{
        LogEvent,
        LogEventFormatVersion,
        LogTopic,
        StructuredLogEvent,
    },
};
use http::{
    header::CONTENT_TYPE,
    HeaderMap,
};
use serde_json::json;

use crate::integrations::failure::classify_integration_response;

/// Shared counter for total log stream egress bytes across all integrations.
/// Integrations atomically increment this; a periodic task drains it and emits
/// a `LogStreamEgress` event.
pub type EgressCounter = Arc<AtomicU64>;

/// Decides which log events an integration receives.
#[derive(Debug, Clone)]
pub enum IntegrationFilter {
    /// Exception integrations (Sentry, PostHog Error Tracking): receive only
    /// `exception` events and nothing else.
    OnlyExceptions,
    /// `subscribed_topics == None` means the integration is subscribed to all
    /// non-exception topics. When `Some`, only the listed topics are delivered.
    General {
        subscribed_topics: Option<BTreeSet<LogTopic>>,
    },
}

impl IntegrationFilter {
    /// Build a `General` filter for an integration, applying topic
    /// subscriptions only for V2 log streams. V1 (legacy) streams ignore
    /// `subscribed_topics` and fall back to receiving all non-exception
    /// topics.
    pub fn for_version(
        version: LogEventFormatVersion,
        subscribed_topics: Option<BTreeSet<LogTopic>>,
    ) -> Self {
        let subscribed_topics = match version {
            LogEventFormatVersion::V2 => subscribed_topics,
            LogEventFormatVersion::V1 => None,
        };
        IntegrationFilter::General { subscribed_topics }
    }

    pub fn allows(&self, event: &LogEvent) -> bool {
        let topic = event.event.topic();
        match self {
            IntegrationFilter::OnlyExceptions => topic == LogTopic::Exception,
            IntegrationFilter::General { subscribed_topics } => {
                // `verification` is the connection test and always passes;
                if topic == LogTopic::Verification {
                    return true;
                }
                // `exception` is only ever routed to exception integrations.
                if topic == LogTopic::Exception {
                    return false;
                }
                match subscribed_topics {
                    // Subscribe-all. `custom_audit` is opt-in (it's gated behind
                    // an entitlement), so it's excluded from the default even
                    // though every other topic, including future ones, is
                    // included.
                    None => topic != LogTopic::CustomAudit,
                    Some(topics) => topics.contains(&topic),
                }
            },
        }
    }
}

pub fn build_event_batches(
    events: Vec<Arc<LogEvent>>,
    batch_size: usize,
    filter: &IntegrationFilter,
) -> Vec<Vec<Arc<LogEvent>>> {
    events
        .into_iter()
        .filter(|ev| filter.allows(ev))
        .collect::<Vec<_>>()
        .chunks(batch_size)
        .map(|arr: &[Arc<LogEvent>]| arr.to_vec())
        .collect()
}

/// Greedily pack `items` into batches of at most `max_entries` items whose
/// serialized JSON array payload stays within `max_bytes`. `size` returns an
/// item's serialized size; the byte accounting adds the array overhead (two
/// brackets per batch, a comma separator between elements) so `max_bytes`
/// bounds the assembled payload. An item that alone exceeds `max_bytes` is
/// placed in its own batch, since a single item can't be split.
pub fn build_sized_batches<T>(
    items: &[T],
    size: impl Fn(&T) -> usize,
    max_entries: usize,
    max_bytes: usize,
) -> Vec<&[T]> {
    let mut batches: Vec<&[T]> = vec![];
    let mut batch = 0..0;
    // Start each batch at two bytes for the enclosing brackets.
    let mut batch_bytes = 2;
    for (i, item) in items.iter().enumerate() {
        let item_bytes = size(item);
        if !batch.is_empty()
            && (batch.len() >= max_entries || batch_bytes + 1 + item_bytes > max_bytes)
        {
            batches.push(&items[batch.clone()]);
            batch.start = batch.end;
            batch_bytes = 2;
        }
        if !batch.is_empty() {
            batch_bytes += 1;
        }
        batch_bytes += item_bytes;
        batch.end = i + 1;
    }
    if !batch.is_empty() {
        batches.push(&items[batch]);
    }
    batches
}

pub fn batch_has_non_egress_events(events: &[Arc<LogEvent>]) -> bool {
    events
        .iter()
        .any(|ev| !matches!(ev.event, StructuredLogEvent::LogStreamEgress { .. }))
}

/// Accumulates integration network egress bytes. Called by integrations after
/// each successful HTTP send. The accumulated bytes are periodically drained by
/// `LogManager::egress_emission_worker` which emits both a `LogStreamEgress`
/// event and a billing `track_call`.
///
/// Note: This should only be called for non-verification requests.
pub fn track_integration_bandwidth(
    num_bytes_egress: u64,
    egress_counter: &EgressCounter,
    metrics_fn: impl FnOnce(u64),
) {
    metrics_fn(num_bytes_egress);
    egress_counter.fetch_add(num_bytes_egress, Ordering::Relaxed);
}

/// Builds a PostHog URL by appending `path_suffix` onto `host`'s existing path
/// rather than replacing it, preserving reverse-proxy path prefixes.
pub fn posthog_endpoint_url(
    host: &str,
    path_suffix: &str,
    query: Option<&str>,
) -> anyhow::Result<reqwest::Url> {
    let mut url: reqwest::Url = host.parse()?;
    let base_path = url.path().trim_end_matches('/');
    let suffix = path_suffix.trim_start_matches('/');
    url.set_path(&format!("{base_path}/{suffix}"));
    url.set_query(query);
    Ok(url)
}

/// Validates a PostHog project token against `{host}/decide?v=3`.
///
/// PostHog's ingestion endpoints return 200 even for invalid project tokens,
/// so both PostHog integrations validate credentials against `/decide`.
pub async fn verify_posthog_creds(
    fetch_client: &dyn FetchClient,
    verify_url: reqwest::Url,
    api_key: &str,
) -> anyhow::Result<()> {
    let payload = json!({
        "api_key": api_key,
        "distinct_id": "convex-verification",
    });
    let header_map = HeaderMap::from_iter([(CONTENT_TYPE, APPLICATION_JSON_CONTENT_TYPE)]);
    let body = Bytes::from(serde_json::to_vec(&payload)?);

    let response = fetch_client
        .fetch(HttpRequestStream {
            url: verify_url,
            method: http::Method::POST,
            headers: header_map,
            body: Some(Box::pin(futures::stream::once(async { Ok(body) }))),
            signal: Box::pin(futures::future::pending()),
        })
        .await;

    classify_integration_response(response).context("Failed to verify PostHog project token")
}

#[cfg(test)]
mod tests {
    use super::posthog_endpoint_url;

    #[test]
    fn test_posthog_endpoint_url_preserves_host_path() -> anyhow::Result<()> {
        assert_eq!(
            posthog_endpoint_url("https://us.i.posthog.com", "decide", Some("v=3"))?.as_str(),
            "https://us.i.posthog.com/decide?v=3"
        );
        assert_eq!(
            posthog_endpoint_url(
                "https://analytics.example.com/api/posthog",
                "decide",
                Some("v=3"),
            )?
            .as_str(),
            "https://analytics.example.com/api/posthog/decide?v=3"
        );
        assert_eq!(
            posthog_endpoint_url(
                "https://analytics.example.com/api/posthog/",
                "/i/v1/logs",
                None,
            )?
            .as_str(),
            "https://analytics.example.com/api/posthog/i/v1/logs"
        );
        assert_eq!(
            posthog_endpoint_url(
                "https://analytics.example.com/api/posthog/",
                "/i/v0/e/",
                None,
            )?
            .as_str(),
            "https://analytics.example.com/api/posthog/i/v0/e/"
        );
        Ok(())
    }
}
