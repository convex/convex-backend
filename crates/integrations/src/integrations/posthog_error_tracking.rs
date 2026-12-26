use std::sync::{
    atomic::Ordering,
    Arc,
};

use bytes::Bytes;
use chrono::{
    DateTime,
    Utc,
};
use common::{
    backoff::Backoff,
    http::{
        fetch::FetchClient,
        HttpRequestStream,
        APPLICATION_JSON_CONTENT_TYPE,
    },
    log_streaming::{
        LogEvent,
        StructuredLogEvent,
    },
    runtime::Runtime,
};
use http::{
    header::CONTENT_TYPE,
    HeaderMap,
};
use model::integrations::types::posthog_logs::DEFAULT_POSTHOG_HOST;
use parking_lot::Mutex;
use serde_json::{
    json,
    Value as JsonValue,
};
use tokio::sync::mpsc;

use crate::{
    consts,
    integrations::{
        failure::{
            classify_integration_response,
            IntegrationEgressFailure,
            IntegrationFailureReporter,
        },
        utils::{
            self,
            build_event_batches,
            posthog_endpoint_url,
            verify_posthog_creds,
            EgressCounter,
            IntegrationFilter,
        },
    },
    metrics::posthog_et_integration_network_egress_bytes,
    IntegrationClient,
    LoggingDeploymentMetadata,
};

pub struct PostHogErrorTrackingIntegration<RT: Runtime> {
    runtime: RT,
    capture_url: reqwest::Url,
    api_key: String,
    fetch_client: Arc<dyn FetchClient>,
    events_receiver: mpsc::Receiver<Vec<Arc<LogEvent>>>,
    backoff: Backoff,
    deployment_metadata: Arc<Mutex<LoggingDeploymentMetadata>>,
    egress_counter: EgressCounter,
    failure_reporter: IntegrationFailureReporter,
}

impl<RT: Runtime> PostHogErrorTrackingIntegration<RT> {
    pub async fn start(
        runtime: RT,
        config: model::integrations::types::posthog_error_tracking::PostHogErrorTrackingConfig,
        fetch_client: Arc<dyn FetchClient>,
        deployment_metadata: Arc<Mutex<LoggingDeploymentMetadata>>,
        egress_counter: EgressCounter,
        failure_reporter: IntegrationFailureReporter,
        should_verify: bool,
    ) -> anyhow::Result<IntegrationClient> {
        tracing::info!("Starting PostHogErrorTrackingIntegration");
        let (tx, rx) = mpsc::channel(consts::POSTHOG_ET_INTEGRATION_EVENTS_BUFFER_SIZE);

        let host = config.host.as_deref().unwrap_or(DEFAULT_POSTHOG_HOST);
        let capture_url = posthog_endpoint_url(host, "i/v0/e/", None)?;

        let integration = Self {
            runtime: runtime.clone(),
            deployment_metadata,
            capture_url,
            api_key: config.api_key.into_value(),
            fetch_client,
            events_receiver: rx,
            backoff: Backoff::new(
                consts::POSTHOG_ET_INTEGRATION_INITIAL_BACKOFF,
                consts::POSTHOG_ET_INTEGRATION_MAX_BACKOFF,
            ),
            egress_counter,
            failure_reporter,
        };

        if should_verify {
            let verify_url = posthog_endpoint_url(host, "decide", Some("v=3"))?;
            verify_posthog_creds(&*integration.fetch_client, verify_url, &integration.api_key)
                .await?;
            tracing::info!("PostHogErrorTrackingIntegration verified!");
        }

        let handle = Arc::new(Mutex::new(
            runtime.spawn("posthog_et_integration", integration.go()),
        ));
        let client = IntegrationClient {
            _handle: handle,
            events_sender: tx,
        };
        Ok(client)
    }

    async fn go(mut self) {
        loop {
            match self.events_receiver.recv().await {
                None => {
                    tracing::warn!("Stopping PostHogErrorTrackingIntegration. Sender was closed.");
                    return;
                },
                Some(ev) => {
                    let batches = build_event_batches(
                        ev,
                        consts::POSTHOG_ET_INTEGRATION_MAX_LOGS_PER_BATCH,
                        &IntegrationFilter::OnlyExceptions,
                    );

                    for batch in batches {
                        match self.process_events(batch).await {
                            Ok(()) => {
                                self.backoff.reset();
                                self.failure_reporter.reset();
                            },
                            Err(e) => self.failure_reporter.record_failure(e).await,
                        }
                    }
                },
            }
        }
    }

    async fn process_events(&mut self, events: Vec<Arc<LogEvent>>) -> anyhow::Result<()> {
        crate::metrics::posthog_et_integration_logs_received(events.len());

        if events.is_empty() {
            return Ok(());
        }

        let deployment_metadata = self.deployment_metadata.lock().clone();
        let mut batch_events = vec![];

        for event in &events {
            let StructuredLogEvent::Exception {
                error,
                user_identifier,
                source,
                udf_server_version,
                request_metadata: _,
            } = &event.event
            else {
                continue;
            };

            let distinct_id = user_identifier
                .as_ref()
                .map(|u| u.to_string())
                .unwrap_or_else(|| deployment_metadata.deployment_name.clone());

            let timestamp: DateTime<Utc> = event.timestamp.as_system_time().into();
            let timestamp_str = timestamp.to_rfc3339();

            // Build frames (NOT reversed — PostHog expects oldest-to-newest)
            let frames: Vec<JsonValue> = error
                .frames
                .as_ref()
                .map(|js_frames| {
                    js_frames
                        .0
                        .iter()
                        .map(|frame| {
                            let function = frame
                                .function_name
                                .as_deref()
                                .or(frame.method_name.as_deref())
                                .unwrap_or("<anonymous>");
                            json!({
                                "platform": "custom",
                                "lang": "javascript",
                                "filename": frame.file_name,
                                "function": function,
                                "lineno": frame.line_number,
                                "colno": frame.column_number,
                                "in_app": true,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            let exception_sources: Vec<&str> = error
                .frames
                .as_ref()
                .map(|f| {
                    f.0.iter()
                        .filter_map(|frame| frame.file_name.as_deref())
                        .collect()
                })
                .unwrap_or_default();

            let exception_functions: Vec<&str> = error
                .frames
                .as_ref()
                .map(|f| {
                    f.0.iter()
                        .map(|frame| {
                            frame
                                .function_name
                                .as_deref()
                                .or(frame.method_name.as_deref())
                                .unwrap_or("<anonymous>")
                        })
                        .collect()
                })
                .unwrap_or_default();

            let lib_version = udf_server_version
                .as_ref()
                .map(|v| v.to_string())
                .unwrap_or_else(|| "unknown".to_string());

            let mut exception = json!({
                "type": "Error",
                "value": error.message,
                "mechanism": { "handled": false, "type": "generic" },
            });
            if !frames.is_empty() {
                exception["stacktrace"] = json!({
                    "type": "raw",
                    "frames": frames,
                });
            }

            let capture_event = json!({
                "event": "$exception",
                "distinct_id": distinct_id,
                "timestamp": timestamp_str,
                "properties": {
                    "$exception_list": [exception],
                    "$exception_level": "error",
                    "$exception_types": ["Error"],
                    "$exception_values": [error.message],
                    "$exception_sources": exception_sources,
                    "$exception_functions": exception_functions,
                    "$lib": "convex",
                    "$lib_version": lib_version,
                    "convex_function": source.udf_path,
                    "convex_function_type": source.udf_type.to_lowercase_string(),
                    "convex_function_runtime": source.module_environment.as_sentry_tag(),
                    "convex_deployment": deployment_metadata.deployment_name,
                    "convex_deployment_type": deployment_metadata.deployment_type.map(|dt| dt.to_string()),
                    "convex_request_id": source.context.request_id.to_string(),
                }
            });

            batch_events.push(capture_event);
        }

        if batch_events.is_empty() {
            return Ok(());
        }
        let batch_size = batch_events.len();

        let payload = json!({
            "api_key": self.api_key,
            "batch": batch_events,
        });

        self.send_batch(serde_json::to_vec(&payload)?).await?;
        crate::metrics::posthog_et_integration_logs_sent(batch_size);

        Ok(())
    }

    async fn send_batch(&mut self, batch_json: Vec<u8>) -> anyhow::Result<()> {
        // PostHog capture API uses the project token in the body, no Authorization
        // header
        let header_map = HeaderMap::from_iter([(CONTENT_TYPE, APPLICATION_JSON_CONTENT_TYPE)]);
        let batch_json = Bytes::from(batch_json);

        let mut last_failure = None;
        for _ in 0..consts::POSTHOG_ET_INTEGRATION_MAX_REQUEST_ATTEMPTS {
            let batch_json = batch_json.clone();
            let response = self
                .fetch_client
                .fetch(HttpRequestStream {
                    url: self.capture_url.clone(),
                    method: http::Method::POST,
                    headers: header_map.clone(),
                    body: Some(Box::pin(futures::stream::once(async { Ok(batch_json) }))),
                    signal: Box::pin(futures::future::pending()),
                })
                .await;

            if let Ok(r) = &response {
                let num_bytes_egress = r.request_size.load(Ordering::Relaxed);
                utils::track_integration_bandwidth(
                    num_bytes_egress,
                    &self.egress_counter,
                    posthog_et_integration_network_egress_bytes,
                );
            }

            match classify_integration_response(response) {
                Ok(()) => return Ok(()),
                Err(failure) if failure.is_rejected() => anyhow::bail!(failure),
                Err(failure) => {
                    let delay = self.backoff.fail(&mut self.runtime.rng());
                    tracing::warn!(
                        "Failed to send in PostHog Error Tracking integration: {failure}. Waiting \
                         {delay:?} before retrying."
                    );
                    last_failure = Some(failure);
                    self.runtime.wait(delay).await;
                },
            }
        }

        anyhow::bail!(IntegrationEgressFailure::retries_exhausted(
            consts::POSTHOG_ET_INTEGRATION_MAX_REQUEST_ATTEMPTS,
            last_failure,
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        atomic::AtomicU64,
        Arc,
    };

    use common::http::{
        fetch::StaticFetchClient,
        HttpResponseStream,
    };
    use futures::FutureExt;
    use http::StatusCode;
    use model::integrations::types::{
        posthog_error_tracking::PostHogErrorTrackingConfig,
        IntegrationType,
    };
    use parking_lot::Mutex;
    use runtime::prod::ProdRuntime;

    use super::PostHogErrorTrackingIntegration;
    use crate::{
        integrations::failure::IntegrationFailureReporter,
        LoggingDeploymentMetadata,
    };

    #[test]
    fn test_posthog_error_tracking_verify_creds_preserves_host_path() -> anyhow::Result<()> {
        let tokio_rt = tokio::runtime::Runtime::new()?;
        let rt = ProdRuntime::new(&tokio_rt);
        tokio_rt.block_on(async move {
            let mut fetch_client = StaticFetchClient::new();
            fetch_client.register_http_route(
                "https://analytics.example.com/api/posthog/decide?v=3".parse()?,
                http::Method::POST,
                |_req| {
                    async move {
                        Ok(HttpResponseStream {
                            status: StatusCode::OK,
                            headers: http::HeaderMap::new(),
                            body: None,
                            url: Some(
                                "https://analytics.example.com/api/posthog/decide?v=3".parse()?,
                            ),
                            request_size: Arc::new(AtomicU64::new(0)),
                        })
                    }
                    .boxed()
                },
            );
            let fetch_client = Arc::new(fetch_client);
            let metadata = Arc::new(Mutex::new(LoggingDeploymentMetadata {
                deployment_name: "test-deployment".to_string(),
                deployment_type: None,
                project_name: None,
                project_slug: None,
                deployment_ref: None,
                deployment_region: None,
            }));

            let _client = PostHogErrorTrackingIntegration::start(
                rt,
                PostHogErrorTrackingConfig {
                    api_key: "phc_test".to_string().into(),
                    host: Some("https://analytics.example.com/api/posthog".to_string()),
                },
                fetch_client.clone(),
                metadata,
                Arc::new(AtomicU64::new(0)),
                IntegrationFailureReporter::new(IntegrationType::PostHogErrorTracking),
                true,
            )
            .await?;

            assert_eq!(fetch_client.num_calls(), 1);
            Ok(())
        })
    }
}
