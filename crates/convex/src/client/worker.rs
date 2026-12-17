use std::{
    collections::BTreeMap,
    convert::Infallible,
    future::Future,
    pin::Pin,
    time::Duration,
};

use convex_sync_types::{
    backoff::Backoff,
    ClientMessage,
    UdfPath,
};
use futures::{
    stream::Peekable,
    StreamExt,
};
use tokio::sync::{
    broadcast,
    mpsc,
    oneshot,
};
use tokio_stream::wrappers::{
    BroadcastStream,
    UnboundedReceiverStream,
};

use crate::{
    base_client::{
        AuthTokenFetcher,
        BaseConvexClient,
        OptimisticUpdate,
        StartedMutation,
        SubscriberId,
    },
    client::{
        QueryResults,
        QuerySubscription,
    },
    sync::{
        ProtocolResponse,
        ReconnectProtocolReason,
        ReconnectRequest,
        SyncProtocol,
    },
    value::Value,
    FunctionResult,
};

const INITIAL_BACKOFF: Duration = Duration::from_millis(100);
const MAX_BACKOFF: Duration = Duration::from_secs(15);

pub enum ClientRequest {
    /// Replies with the optimistic update's error if it fails, in which case
    /// the mutation isn't sent.
    Mutation(
        MutationRequest,
        oneshot::Sender<anyhow::Result<oneshot::Receiver<FunctionResult>>>,
    ),
    Action(
        ActionRequest,
        oneshot::Sender<oneshot::Receiver<FunctionResult>>,
    ),
    Subscribe(
        SubscribeRequest,
        oneshot::Sender<QuerySubscription>,
        mpsc::UnboundedSender<ClientRequest>,
    ),
    Unsubscribe(UnsubscribeRequest),
    Authenticate(Option<AuthTokenFetcher>),
}

pub struct MutationRequest {
    pub udf_path: UdfPath,
    pub args: BTreeMap<String, Value>,
    pub optimistic_update: Option<OptimisticUpdate>,
}

pub struct ActionRequest {
    pub udf_path: UdfPath,
    pub args: BTreeMap<String, Value>,
}

pub struct SubscribeRequest {
    pub udf_path: UdfPath,
    pub args: BTreeMap<String, Value>,
}

#[derive(Debug)]
pub struct UnsubscribeRequest {
    pub subscriber_id: SubscriberId,
}

type ClientRequestReceiver = Peekable<UnboundedReceiverStream<ClientRequest>>;

pub async fn worker<T: SyncProtocol>(
    mut protocol_response_receiver: mpsc::UnboundedReceiver<ProtocolResponse>,
    client_request_receiver: mpsc::UnboundedReceiver<ClientRequest>,
    mut watch_sender: broadcast::Sender<QueryResults>,
    mut base_client: BaseConvexClient,
    mut protocol_manager: T,
) -> Infallible {
    let mut client_request_receiver =
        UnboundedReceiverStream::new(client_request_receiver).peekable();
    let mut backoff = Backoff::new(INITIAL_BACKOFF, MAX_BACKOFF);
    loop {
        let e = loop {
            match _worker_once(
                &mut protocol_response_receiver,
                &mut client_request_receiver,
                &mut watch_sender,
                &mut base_client,
                &mut protocol_manager,
            )
            .await
            {
                Ok(()) => backoff.reset(),
                Err(e) => break e,
            }
        };

        let delay = backoff.fail(&mut rand::rng());
        tracing::error!(
            "Convex Client Worker failed: {e:?}. Backing off for {delay:?} and retrying."
        );
        // Keep answering requests during the backoff. Their messages are sent
        // after the reconnect.
        answer_requests_until(
            tokio::time::sleep(delay),
            &mut client_request_receiver,
            &mut base_client,
            &mut watch_sender,
        )
        .await;

        // Requests are answered between here and
        // `resend_ongoing_queries_mutations` below, and their
        // messages queue up in `base_client`. Mutations still reach the server
        // in the order they were made, because the resend clears that queue
        // and rebuilds it from `RequestManager::restart`, which returns the
        // ongoing requests in request-id order.
        protocol_manager
            .reconnect(ReconnectRequest {
                reason: e,
                max_observed_timestamp: base_client.max_observed_timestamp(),
            })
            .await;
        // Drop responses from the old connection, which would otherwise be
        // applied to the state reset for the new one.
        let reconnect_started = async {
            while let Some(protocol_response) = protocol_response_receiver.recv().await {
                if matches!(protocol_response, ProtocolResponse::ReconnectStarted) {
                    break;
                }
            }
        };
        answer_requests_until(
            reconnect_started,
            &mut client_request_receiver,
            &mut base_client,
            &mut watch_sender,
        )
        .await;
        // Notify watchers of rolled back optimistic updates.
        let results = base_client.resend_ongoing_queries_mutations().await;
        publish(results, &mut watch_sender);
        // We'll flush messages from base_client inside the next call to
        // `_worker_once`.
    }
}

async fn _worker_once<T: SyncProtocol>(
    protocol_response_receiver: &mut mpsc::UnboundedReceiver<ProtocolResponse>,
    client_request_receiver: &mut ClientRequestReceiver,
    watch_sender: &mut broadcast::Sender<QueryResults>,
    base_client: &mut BaseConvexClient,
    protocol_manager: &mut T,
) -> Result<(), ReconnectProtocolReason> {
    // Flush outgoing messages, e.g. from an outer reconnect or the last
    // request.
    communicate(
        base_client,
        protocol_response_receiver,
        client_request_receiver,
        watch_sender,
        protocol_manager,
    )
    .await?;

    tokio::select! {
        Some(protocol_response) = protocol_response_receiver.recv() => {
            handle_protocol_response(base_client, watch_sender, protocol_response)?;
        }
        Some(client_request) = client_request_receiver.next() => {
            handle_client_request(
                base_client,
                watch_sender,
                client_request,
            )
            .await;
        },
        // TODO: this else branch will lead to an infinite loop if both channels
        // are closed
        else => (),
    }
    Ok(())
}

/// Applies a request to `base_client` and replies without waiting for its
/// messages to be sent, so requests are answered while the WebSocket is
/// disconnected. The messages are sent in order by the next [`communicate`].
///
/// The exception is setting an auth fetcher, which returns once the fetcher
/// has returned the first token.
async fn handle_client_request(
    base_client: &mut BaseConvexClient,
    watch_sender: &mut broadcast::Sender<QueryResults>,
    client_request: ClientRequest,
) {
    match client_request {
        ClientRequest::Subscribe(query, tx, request_sender) => {
            let watch = watch_sender.subscribe();
            let SubscribeRequest { udf_path, args } = query;
            let subscriber_id = base_client.subscribe(udf_path, args);
            let subscription = QuerySubscription {
                subscriber_id,
                request_sender,
                watch: BroadcastStream::new(watch),
                current: base_client.latest_results().get(&subscriber_id).cloned(),
                yield_initial: true,
            };
            let _ = tx.send(subscription);
        },
        ClientRequest::Mutation(mutation, tx) => {
            let MutationRequest {
                udf_path,
                args,
                optimistic_update,
            } = mutation;
            let result = base_client.start_mutation(udf_path, args, optimistic_update);
            let result_receiver = match result {
                Ok(StartedMutation {
                    result_receiver,
                    optimistic_results,
                }) => {
                    if let Some(optimistic_results) = optimistic_results {
                        // Notify watchers of the optimistic query results
                        let _ = watch_sender.send(optimistic_results);
                    }
                    Ok(result_receiver)
                },
                Err(e) => Err(e),
            };
            let _ = tx.send(result_receiver);
        },
        ClientRequest::Action(action, tx) => {
            let ActionRequest { udf_path, args } = action;
            let result_receiver = base_client.action(udf_path, args);
            let _ = tx.send(result_receiver);
        },
        ClientRequest::Unsubscribe(unsubscribe) => {
            let UnsubscribeRequest { subscriber_id } = unsubscribe;
            let results = base_client.unsubscribe(subscriber_id);
            publish(results, watch_sender);
        },
        ClientRequest::Authenticate(fetcher) => {
            base_client.set_auth_fetcher(fetcher).await;
        },
    }
}

/// Sends `results` to watchers, if the call that returned them changed any.
fn publish(results: Option<QueryResults>, watch_sender: &mut broadcast::Sender<QueryResults>) {
    if let Some(results) = results {
        let _ = watch_sender.send(results);
    }
}

/// Awaits `future` while answering client requests, and returns its output.
async fn answer_requests_until<F: Future>(
    future: F,
    client_request_receiver: &mut ClientRequestReceiver,
    base_client: &mut BaseConvexClient,
    watch_sender: &mut broadcast::Sender<QueryResults>,
) -> F::Output {
    tokio::pin!(future);
    loop {
        // Auth changes wait for the connection: a reconnect fails the requests
        // made before one, and an auth callback may need the network.
        let request_before_auth_change = Pin::new(&mut *client_request_receiver)
            .next_if(|request| !matches!(request, ClientRequest::Authenticate(_)));
        tokio::select! {
            output = &mut future => return output,
            Some(client_request) = request_before_auth_change => {
                handle_client_request(base_client, watch_sender, client_request).await;
            },
        }
    }
}

/// Flush all messages to the protocol while processing server messages and
/// client requests.
async fn communicate<P: SyncProtocol>(
    base_client: &mut BaseConvexClient,
    protocol_response_receiver: &mut mpsc::UnboundedReceiver<ProtocolResponse>,
    client_request_receiver: &mut ClientRequestReceiver,
    watch_sender: &mut broadcast::Sender<QueryResults>,
    protocol: &mut P,
) -> Result<(), ReconnectProtocolReason> {
    loop {
        // Handle responses that arrived during the last send, so after an
        // error the remaining messages are resent after the reconnect rather
        // than written to a failed connection.
        while let Ok(protocol_response) = protocol_response_receiver.try_recv() {
            handle_protocol_response(base_client, watch_sender, protocol_response)?;
        }
        let Some(modification) = base_client.pop_next_message() else {
            return Ok(());
        };
        let request_id = match &modification {
            ClientMessage::Mutation { request_id, .. }
            | ClientMessage::Action { request_id, .. } => Some(*request_id),
            _ => None,
        };
        // The send never waits on this worker, since responses are forwarded
        // on an unbounded channel.
        // Sends wait while the WebSocket is disconnected; keep answering
        // requests so callers aren't blocked until it reconnects. Their
        // messages queue up behind this one.
        let result = answer_requests_until(
            protocol.send(modification),
            client_request_receiver,
            base_client,
            watch_sender,
        )
        .await;
        // A message whose send failed was dropped without being written.
        if let (Ok(()), Some(request_id)) = (result, request_id) {
            base_client.mark_request_sent(request_id);
        }
    }
}

fn handle_protocol_response(
    base_client: &mut BaseConvexClient,
    watch_sender: &mut broadcast::Sender<QueryResults>,
    protocol_response: ProtocolResponse,
) -> Result<(), ReconnectProtocolReason> {
    match protocol_response {
        ProtocolResponse::ServerMessage(msg) => {
            if let Some(subscriber_id_to_latest_value) = base_client.receive_message(msg)? {
                // Notify watchers of the new consistent query results at new timestamp
                let _ = watch_sender.send(subscriber_id_to_latest_value);
            }
        },
        ProtocolResponse::Failure => {
            return Err("ProtocolFailure".into());
        },
        ProtocolResponse::ReconnectStarted => {},
    }
    Ok(())
}
