//! Counts and reports to Sentry the request arguments that a handler's argument
//! type doesn't declare, for the `Json` and `Query` extractors.

use axum::extract::MatchedPath;
use http::{
    Extensions,
    HeaderMap,
    HeaderValue,
    Method,
};
use metrics::{
    log_counter_with_labels,
    register_convex_counter,
    MetricLabel,
};
use serde::{
    Deserialize,
    Deserializer,
};

use crate::http::CONVEX_CLIENT_HEADER;

register_convex_counter!(
    HTTP_REQUESTS_WITH_UNKNOWN_FIELDS_TOTAL,
    "HTTP requests whose JSON body (`source=body`) or query string (`source=query`) has fields \
     the handler's argument type doesn't declare: the requests `#[serde(deny_unknown_fields)]` \
     would reject. `endpoint` is the route pattern, such as \
     `/api/v1/deployments/{deployment_name}/delete`",
    &["endpoint", "method", "source"]
);

/// Deserializes `T` and counts the fields of the input that `T` doesn't
/// declare: the fields `#[serde(deny_unknown_fields)]` would reject. It wraps
/// the target type rather than the deserializer so that axum's parsing, and its
/// error messages, stay the same.
///
/// serde buffers the input of `#[serde(flatten)]` fields and of untagged and
/// internally tagged enums before `T` reads it, so unknown fields there aren't
/// counted.
pub(super) struct ReportUnknownFields<T> {
    pub(super) value: T,
    pub(super) unknown_fields: UnknownFields,
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for ReportUnknownFields<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut unknown_fields = UnknownFields::default();
        let value = serde_ignored::deserialize(deserializer, |_path| unknown_fields.count += 1)?;
        Ok(Self {
            value,
            unknown_fields,
        })
    }
}

#[derive(Default, Debug)]
pub(super) struct UnknownFields {
    count: usize,
}

impl UnknownFields {
    pub(super) fn report(self, source: ArgumentSource, origin: &ArgumentsOrigin) {
        if self.count == 0 {
            return;
        }
        // Same fallback as `stats_middleware`: requests that matched no route.
        let endpoint = origin
            .endpoint
            .as_ref()
            .map_or("unknown", |path| path.as_str());
        let source: &'static str = source.into();
        log_request_with_unknown_fields(endpoint, origin.method.as_str(), source);
        let client = origin
            .client
            .as_ref()
            .and_then(|client| client.to_str().ok())
            .unwrap_or("unknown");
        report_to_sentry(endpoint, origin.method.as_str(), source, client);
    }
}

/// Sends one Sentry event per request so that the per-request scope tags, such
/// as `team_id` (set by the services that serve these routes), show which teams
/// would break if a route started rejecting unknown fields. The fingerprint
/// groups the events into one issue per route and source. The metric's labels
/// stay low-cardinality. `client` is the `Convex-Client` header, which most
/// platform API handlers don't otherwise put on the scope.
fn report_to_sentry(endpoint: &str, method: &str, source: &'static str, client: &str) {
    let event = sentry::protocol::Event {
        level: sentry::Level::Info,
        message: Some(format!(
            "{method} {endpoint} received unknown {source} fields"
        )),
        fingerprint: vec![
            "unknown-request-fields".into(),
            method.to_owned().into(),
            endpoint.to_owned().into(),
            source.into(),
        ]
        .into(),
        tags: [
            ("endpoint".to_owned(), endpoint.to_owned()),
            ("method".to_owned(), method.to_owned()),
            ("unknown_fields_source".to_owned(), source.to_owned()),
            ("convex_client".to_owned(), client.to_owned()),
        ]
        .into_iter()
        .collect(),
        ..Default::default()
    };
    sentry::capture_event(event);
}

#[derive(Clone, Copy, strum::IntoStaticStr)]
#[strum(serialize_all = "snake_case")]
pub(super) enum ArgumentSource {
    Body,
    Query,
}

/// The handler and client of a request, captured before its body is consumed.
pub(super) struct ArgumentsOrigin {
    method: Method,
    /// The route pattern, without the request's path parameters.
    endpoint: Option<MatchedPath>,
    client: Option<HeaderValue>,
}

impl ArgumentsOrigin {
    pub(super) fn new(method: &Method, extensions: &Extensions, headers: &HeaderMap) -> Self {
        Self {
            method: method.clone(),
            endpoint: extensions.get::<MatchedPath>().cloned(),
            client: headers.get(CONVEX_CLIENT_HEADER).cloned(),
        }
    }
}

fn log_request_with_unknown_fields(endpoint: &str, method: &str, source: &'static str) {
    log_counter_with_labels(
        &HTTP_REQUESTS_WITH_UNKNOWN_FIELDS_TOTAL,
        1,
        vec![
            MetricLabel::new("endpoint", endpoint),
            MetricLabel::new("method", method),
            MetricLabel::new("source", source),
        ],
    );
}
