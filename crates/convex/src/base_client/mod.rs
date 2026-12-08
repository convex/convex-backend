//! The synchronous state machine for Convex. It's
//! recommended to use the higher level [`ConvexClient`] unless you are building
//! a framework.
//!
//! See docs for [`BaseConvexClient`].
use std::{
    cmp,
    collections::{
        BTreeMap,
        BTreeSet,
        VecDeque,
    },
    future::Future,
    pin::Pin,
};

use convex_sync_types::{
    types::SerializedArgs,
    AuthenticationToken,
    CanonicalizedUdfPath,
    ClientMessage,
    IdentityVersion,
    QueryId,
    QuerySetModification,
    QuerySetVersion,
    SessionRequestSeqNumber,
    StateModification,
    StateVersion,
    Timestamp,
    UdfPath,
};
use serde_json::json;
use tokio::sync::oneshot;

#[cfg(doc)]
use crate::ConvexClient;
use crate::{
    convex_logs,
    sync::{
        ReconnectProtocolReason,
        ServerMessage,
    },
    value::Value,
    ConvexError,
};

mod request_manager;
use request_manager::{
    RequestId,
    RequestManager,
};
mod query_result;
pub use query_result::{
    FunctionResult,
    QueryResults,
};
mod optimistic_updates;
pub use optimistic_updates::{
    OptimisticLocalStore,
    OptimisticQuery,
    OptimisticUpdate,
};
use optimistic_updates::{
    OptimisticQueryResults,
    Query,
    QueryResultsMap,
};

use self::request_manager::RequestType;

/// A callback that fetches an auth token. The `bool` parameter indicates
/// whether a forced refresh is requested (e.g. on websocket reconnect).
pub type AuthTokenFetcher = Box<
    dyn Fn(bool) -> Pin<Box<dyn Future<Output = anyhow::Result<AuthenticationToken>> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, Eq, PartialEq, PartialOrd, Ord, Debug)]
struct QueryToken(String);

#[derive(Clone, Debug)]
struct LocalQuery {
    id: QueryId,
    canonicalized_udf_path: CanonicalizedUdfPath,
    args: BTreeMap<String, Value>,
    num_subscribers: usize, // TODO: remove
    /// A unique index value for each subscription to this query.
    ///
    /// Must be incremented each time a new subscription is added, and never
    /// decremented.
    subscription_index: usize,
}

/// An identifier for a single subscriber to a query.
#[derive(Copy, Clone, Debug, Default, Eq, PartialEq, PartialOrd, Ord, Hash)]
pub struct SubscriberId(QueryId, usize);

impl SubscriberId {
}

fn serialize_path_and_args(
    udf_path: &CanonicalizedUdfPath,
    args: &BTreeMap<String, Value>,
) -> QueryToken {
    let json_args: serde_json::Map<String, serde_json::Value> = args
        .iter()
        .map(|(key, value)| (key.clone(), value.into()))
        .collect();
    let json = json!({
        "udfPath": udf_path.to_string(),
        "args": [json_args],
    });
    QueryToken(json.to_string())
}

#[derive(Default)]
struct LocalSyncState {
    next_query_id: QueryId,
    query_set_version: QuerySetVersion,
    query_set: BTreeMap<QueryToken, LocalQuery>,
    query_id_to_token: BTreeMap<QueryId, QueryToken>,
    latest_results: QueryResults,
    identity_version: IdentityVersion,
    auth_fetcher: Option<AuthTokenFetcher>,
    /// The token the client last authenticated with.
    token: AuthenticationToken,
}

impl LocalSyncState {
    fn subscribe(
        &mut self,
        udf_path: UdfPath,
        args: BTreeMap<String, Value>,
    ) -> (Option<ClientMessage>, SubscriberId) {
        let canonicalized_udf_path = udf_path.clone().canonicalize();
        let query_token = serialize_path_and_args(&canonicalized_udf_path, &args);

        if let Some(existing_entry) = self.query_set.get_mut(&query_token) {
            // This is a new subscription to an existing query.
            existing_entry.num_subscribers += 1;
            existing_entry.subscription_index += 1;
            let query_id = existing_entry.id;
            let subscription = SubscriberId(query_id, existing_entry.subscription_index);
            let prev = self.latest_results.subscribers.insert(subscription);
            assert!(prev.is_none(), "INTERNAL BUG: Subscriber ID already taken.");
            return (None, subscription);
        }

        let query_id = self.next_query_id;
        self.next_query_id = QueryId::new(self.next_query_id.get_id() + 1);
        let base_version = self.query_set_version;
        let new_version = self.query_set_version.incr();

        let add = QuerySetModification::Add(convex_sync_types::Query {
            query_id,
            udf_path,
            args: SerializedArgs::from_args(vec![Value::Object(args.clone()).into()])
                .expect("Could not serialize query arguments"),
            journal: None,
            component_path: None,
        });
        let message = ClientMessage::ModifyQuerySet {
            base_version,
            new_version,
            modifications: vec![add],
        };

        let query = LocalQuery {
            id: query_id,
            canonicalized_udf_path,
            args,
            num_subscribers: 1,
            subscription_index: 0,
        };

        self.query_set.insert(query_token.clone(), query);
        self.query_id_to_token.insert(query_id, query_token.clone());
        let subscription = SubscriberId(query_id, 0);
        let prev = self.latest_results.subscribers.insert(subscription);
        assert!(prev.is_none(), "INTERNAL BUG: Subscriber ID already taken.");
        (Some(message), subscription)
    }

    /// Remove a subscriber. If it was its query's last one, remove the query
    /// and return its token and the message that tells the server.
    fn remove_subscriber(
        &mut self,
        subscriber_id: SubscriberId,
    ) -> Option<(QueryToken, ClientMessage)> {
        let query_id = self
            .latest_results
            .subscribers
            .remove(&subscriber_id)
            .expect("INTERNAL BUG: Dropped unknown Subscriber ID")
            .0;
        let query_token = match self.query_token(query_id) {
            None => panic!("INTERNAL BUG: Unknown query id {query_id}"),
            Some(t) => t,
        };
        let local_query = match self.query_set.get_mut(&query_token) {
            None => panic!("INTERNAL BUG: No query found for query token {query_token:?}",),
            Some(q) => q,
        };

        // Update local state
        if local_query.num_subscribers > 1 {
            local_query.num_subscribers -= 1;
            return None;
        }
        self.query_set.remove(&query_token);
        self.query_id_to_token.remove(&query_id);
        self.latest_results.results.remove(&query_id);

        let base_version = self.query_set_version;
        let new_version = self.query_set_version.incr();

        let remove = QuerySetModification::Remove { query_id };
        let message = ClientMessage::ModifyQuerySet {
            base_version,
            new_version,
            modifications: vec![remove],
        };
        Some((query_token, message))
    }

    fn query_token(&self, query_id: QueryId) -> Option<QueryToken> {
        self.query_id_to_token.get(&query_id).cloned()
    }

    fn authenticate(&mut self, token: AuthenticationToken) -> ClientMessage {
        self.token = token.clone();
        let base_version = self.identity_version;
        self.identity_version.incr();
        ClientMessage::Authenticate {
            base_version,
            token,
        }
    }

    async fn restart(&mut self) -> Vec<ClientMessage> {
        self.identity_version = IdentityVersion::default();
        let mut messages = Vec::new();

        // If we have a fetcher, get a fresh token for the new connection.
        if let Some(ref fetcher) = self.auth_fetcher {
            let token = match fetcher(true).await {
                Ok(token) => token,
                Err(e) => {
                    // Reconnect as the same user rather than without auth.
                    tracing::error!(
                        "Auth fetcher failed during reconnect: {e:?}. Using the previous token."
                    );
                    self.token.clone()
                },
            };
            if token != AuthenticationToken::None {
                messages.push(ClientMessage::Authenticate {
                    base_version: self.identity_version,
                    token: token.clone(),
                });
                self.identity_version.incr();
            }
            self.token = token;
        }

        let mut modifications = Vec::new();
        for local_query in self.query_set.values() {
            let add = QuerySetModification::Add(convex_sync_types::Query {
                query_id: local_query.id,
                udf_path: local_query.canonicalized_udf_path.clone().into(),
                args: SerializedArgs::from_args(vec![
                    Value::Object(local_query.args.clone()).into()
                ])
                .expect("Could not serialize query arguments"),
                journal: None,
                component_path: None,
            });
            modifications.push(add)
        }
        self.query_set_version = QuerySetVersion::default();
        let base_version = self.query_set_version;
        let new_version = self.query_set_version.incr();

        messages.push(ClientMessage::ModifyQuerySet {
            base_version,
            new_version,
            modifications,
        });

        messages
    }
}

#[derive(Debug)]
struct RemoteQuerySet {
    version: StateVersion,
    remote_query_set: BTreeMap<QueryId, FunctionResult>,
}

impl RemoteQuerySet {
    fn new() -> Self {
        Self {
            version: StateVersion::initial(),
            remote_query_set: Default::default(),
        }
    }

    /// Start over at the initial version for a new connection, keeping the
    /// last results of queries matching `keep`. The server resends every
    /// query in its first transition on the new connection, so until then
    /// these stand in rather than the queries appearing to have no result.
    fn restart(&mut self, keep: impl Fn(QueryId) -> bool) {
        self.version = StateVersion::initial();
        self.remote_query_set.retain(|query_id, _| keep(*query_id));
    }

    fn transition(&mut self, transition: ServerMessage) -> Result<(), ReconnectProtocolReason> {
        let ServerMessage::Transition {
            start_version,
            end_version,
            modifications,
            client_clock_skew: _,
            server_ts: _,
        } = transition
        else {
            panic!("not transition");
        };
        if start_version != self.version {
            tracing::error!(
                "INTERNAL BUG: Protocol Error start_version {:?} is different from self.version \
                 {:?}",
                start_version,
                self.version
            );
            return Err("StartVersionMismatch".into());
        }
        for modification in modifications {
            match modification {
                StateModification::QueryUpdated {
                    query_id,
                    value,
                    log_lines,
                    journal: _,
                } => {
                    for log_line in log_lines.0 {
                        convex_logs!("{}", log_line);
                    }
                    self.remote_query_set
                        .insert(query_id, FunctionResult::Value(value));
                },
                StateModification::QueryFailed {
                    query_id,
                    error_message,
                    log_lines,
                    journal: _,
                    error_data,
                } => {
                    for log_line in log_lines.0 {
                        convex_logs!("{}", log_line);
                    }
                    let function_result = match error_data {
                        Some(v) => FunctionResult::ConvexError(ConvexError {
                            message: error_message,
                            data: v,
                        }),
                        None => FunctionResult::ErrorMessage(error_message),
                    };
                    self.remote_query_set.insert(query_id, function_result);
                },
                StateModification::QueryRemoved { query_id } => {
                    self.remote_query_set.remove(&query_id);
                },
            }
        }
        self.version = end_version;
        Ok(())
    }
}

/// A mutation started by
/// [`BaseConvexClient::mutation_with_optimistic_update`].
pub struct StartedMutation {
    /// Receives the mutation's result once it's reflected in query results.
    pub result_receiver: oneshot::Receiver<FunctionResult>,
    /// The query results with the optimistic update applied, if it changed
    /// any subscribed query.
    pub optimistic_results: Option<QueryResults>,
}

/// The synchronous state machine for the `ConvexClient`. It's recommended to
/// use the higher level `ConvexClient` unless you are building a framework.
///
/// This struct should be used instead of the `ConvexClient` when you want the
/// ability to build consistent client views. For example, in order to use your
/// own websocket manager or make a client compatible with another language
/// (e.g. Swift or Python).
///
/// For the latter use case, we strongly recommend you to take a look at the
/// implementation of the `ConvexClient`. The recommended pattern to use an
/// [`BaseConvexClient`] is to create a background thread to manage actions on
/// queries/mutations and incoming websocket connections, and use that to
/// advance the BaseConvexClient's state.
///
/// ## Managing Convex State
/// The main methods, [`subscribe`](Self::subscribe()),
/// [`unsubscribe`](Self::unsubscribe()), and
/// [`mutation`](Self::mutation()) directly correspond to its
/// equivalent for the external [ConvexClient].
///
/// The only different method is [`get_query`](Self::get_query()), which
/// returns the current value for a query given its query id. This method can be
/// used to synchronously request the current value, as opposed to a stream of
/// values in [`subscribe`](crate::ConvexClient::subscribe()).
///
/// **Note: these methods have the side effect of
/// adding messages to be sent to the server, so you would need to flush all
/// outgoing messages by looping on
/// [`pop_next_message`](Self::pop_next_message()) after each call of the above
/// functions.**
///
/// ## Watching for consistent updates to queries
/// To watch for consistent changes in query values, you can add the following
/// code to the background thread:
/// ```no_run
/// use convex::base_client::BaseConvexClient;
/// use convex::Value;
/// use convex_sync_types::ServerMessage;
///
/// fn on_receive_server_message(mut base_client: BaseConvexClient, msg: ServerMessage<Value>) {
///     let res = base_client.receive_message(msg).expect("Base client error");
///     if let Some(latest_result_map) = res {
///         for (subscriber_id, function_result) in latest_result_map.iter() {
///             // Notify components of the updated_value
///         }
///     }
/// }
/// ```
///
/// ## Managing Web Socket States
/// To manage websocket messages, use
/// [`receive_message`](Self::receive_message()) (for incoming messages from the
/// server) and [`pop_next_message`](Self::pop_next_message()) (for outgoing
/// messages to send to the server). **The [`BaseConvexClient`] does not
/// send these messages, so you will have to regularly monitor if there are
/// messages to be sent by calling
/// [`pop_next_message`](Self::pop_next_message()).**
///
/// Additionally, when the websocket reconnects, you should call
/// [`resend_ongoing_queries_mutations`](Self::resend_ongoing_queries_mutations()) and loop on
/// [`pop_next_message`](Self::pop_next_message()) to resend requests to the
/// Server to resubscribe to queries and perform ongoing mutations.
///
/// After writing a popped mutation or action message to the WebSocket, or
/// attempting to, call [`mark_request_sent`](Self::mark_request_sent()) with
/// its request id before calling
/// [`resend_ongoing_queries_mutations`](Self::resend_ongoing_queries_mutations()).
/// Actions that weren't marked are resent after a reconnect, so an action
/// that was written but not marked could run twice. If you can't tell whether
/// a message reached the server, mark it.
///
/// #### [`pop_next_message`](Self::pop_next_message()) should be called after the following methods:
/// - [`resend_ongoing_queries_mutations`](Self::resend_ongoing_queries_mutations())
/// - [`subscribe`](Self::unsubscribe())
/// - [`unsubscribe`](Self::unsubscribe())
/// - [`mutation`](Self::unsubscribe())
pub struct BaseConvexClient {
    state: LocalSyncState,
    remote_query_set: RemoteQuerySet,
    optimistic_query_results: OptimisticQueryResults,
    request_manager: RequestManager,
    next_request_id: SessionRequestSeqNumber,
    /// The first request id issued after auth last changed.
    auth_changed_at: SessionRequestSeqNumber,
    outgoing_message_queue: VecDeque<ClientMessage>,
    max_observed_timestamp: Option<Timestamp>,
}

impl BaseConvexClient {
    /// Construct a new [`BaseConvexClient`].
    pub fn new() -> Self {
        let request_manager = RequestManager::new();
        let state = LocalSyncState::default();
        let remote_query_set = RemoteQuerySet::new();
        let optimistic_query_results: OptimisticQueryResults = Default::default();
        let next_request_id: SessionRequestSeqNumber = 0;

        BaseConvexClient {
            request_manager,
            state,
            remote_query_set,
            optimistic_query_results,
            next_request_id,
            auth_changed_at: 0,
            outgoing_message_queue: VecDeque::new(),
            max_observed_timestamp: None,
        }
    }

    /// Update state to be subscribed to a query and add subscription request to
    /// the outgoing message queue.
    ///
    /// After calling this, it is highly recommended to loop on
    /// [`pop_next_message`](Self::pop_next_message()) to flush websocket
    /// messages to the server.
    pub fn subscribe(&mut self, udf_path: UdfPath, args: BTreeMap<String, Value>) -> SubscriberId {
        let (modification, subscription) = self.state.subscribe(udf_path, args);
        if let Some(modification) = modification {
            self.outgoing_message_queue.push_back(modification);
        }
        // A new query may already have a value set by an optimistic update.
        if let Some(query_token) = self.state.query_token(subscription.0) {
            self.update_latest_results(BTreeSet::from([query_token]));
        }
        subscription
    }

    /// Update state to be unsubscribed to a query and add unsubscription
    /// request to the outgoing message queue.
    ///
    /// Returns the new [`QueryResults`] if this changed the result of another
    /// subscribed query, which happens when a pending optimistic update read
    /// the unsubscribed query.
    ///
    /// After calling this, it is highly recommended to loop on
    /// [`pop_next_message`](Self::pop_next_message()) to flush websocket
    /// messages to the server.
    #[must_use = "publish the returned results to subscribers"]
    pub fn unsubscribe(&mut self, subscriber_id: SubscriberId) -> Option<QueryResults> {
        let (query_token, message) = self.state.remove_subscriber(subscriber_id)?;
        self.outgoing_message_queue.push_back(message);
        // The query's server result won't be kept up to date, so it mustn't be
        // given to a later subscription to the same query.
        if !self.optimistic_query_results.has_updates() {
            self.optimistic_query_results.remove_query(&query_token);
            return None;
        }
        // Pending optimistic updates run again without it, so a value they set
        // is still there, as for a query never subscribed to. An update that
        // read this query can then set other queries differently.
        self.on_query_result_changes(BTreeSet::new())
            .then(|| self.state.latest_results.clone())
    }

    /// Return the local value of a query.
    pub fn get_query(&self, query_id: QueryId) -> Option<FunctionResult> {
        self.local_query_result(query_id)
    }

    /// Track mutation and add mutation request to the outgoing message queue.
    ///
    /// After calling this, it is highly recommended to loop on
    /// [`pop_next_message`](Self::pop_next_message()) to flush websocket
    /// messages to the server.
    pub fn mutation(
        &mut self,
        udf_path: UdfPath,
        args: BTreeMap<String, Value>,
    ) -> oneshot::Receiver<FunctionResult> {
        self.start_mutation(udf_path, args, None)
            .expect("INTERNAL BUG: Mutation without an optimistic update failed")
            .result_receiver
    }

    /// Like [`mutation`](Self::mutation()), but also applies an
    /// [`OptimisticUpdate`] to local query results while the mutation is in
    /// flight.
    ///
    /// The update is rolled back once the mutation's result is reflected in
    /// query results from the server, or when the mutation fails.
    ///
    /// If the update changed any subscribed query's result, the new
    /// [`QueryResults`] are returned in
    /// [`StartedMutation::optimistic_results`] so they can be published to
    /// subscribers.
    ///
    /// If the update fails (see [`OptimisticUpdate`]), its error is returned
    /// and the client is left as if this was never called: the mutation isn't
    /// sent.
    ///
    /// After calling this, it is highly recommended to loop on
    /// [`pop_next_message`](Self::pop_next_message()) to flush websocket
    /// messages to the server.
    pub fn mutation_with_optimistic_update(
        &mut self,
        udf_path: UdfPath,
        args: BTreeMap<String, Value>,
        optimistic_update: OptimisticUpdate,
    ) -> anyhow::Result<StartedMutation> {
        self.start_mutation(udf_path, args, Some(optimistic_update))
    }

    /// The shared body of [`mutation`](Self::mutation()) and
    /// [`mutation_with_optimistic_update`](Self::mutation_with_optimistic_update()).
    /// Only fails if `optimistic_update` does.
    pub(crate) fn start_mutation(
        &mut self,
        udf_path: UdfPath,
        args: BTreeMap<String, Value>,
        optimistic_update: Option<OptimisticUpdate>,
    ) -> anyhow::Result<StartedMutation> {
        let request_id = self.next_request_id;
        let mut optimistic_results = None;
        if let Some(update) = optimistic_update {
            let changed_query_tokens = self
                .optimistic_query_results
                .apply_optimistic_update(update, RequestId::new(request_id))?;
            if self.update_latest_results(changed_query_tokens) {
                optimistic_results = Some(self.state.latest_results.clone());
            }
        }
        self.next_request_id = request_id + 1;
        tracing::info!("Starting mutation {udf_path} with id {request_id}");
        let message = ClientMessage::Mutation {
            request_id,
            udf_path,
            args: SerializedArgs::from_args(vec![Value::Object(args).into()])
                .expect("Failed to serialize arguments"),
            component_path: None,
        };

        let result_receiver = self.request_manager.track_request(
            &message,
            RequestId::new(request_id),
            RequestType::Mutation,
        );
        self.outgoing_message_queue.push_back(message);
        Ok(StartedMutation {
            result_receiver,
            optimistic_results,
        })
    }

    /// Track action and add action request to the outgoing message queue.
    ///
    /// After calling this, it is highly recommended to loop on
    /// [`pop_next_message`](Self::pop_next_message()) to flush websocket
    /// messages to the server.
    pub fn action(
        &mut self,
        udf_path: UdfPath,
        args: BTreeMap<String, Value>,
    ) -> oneshot::Receiver<FunctionResult> {
        let request_id = self.next_request_id;
        self.next_request_id = request_id + 1;
        tracing::info!("Starting action {udf_path:?} with id {request_id:?}");
        let message = ClientMessage::Action {
            request_id,
            udf_path,
            args: SerializedArgs::from_args(vec![Value::Object(args).into()]).unwrap(),
            component_path: None,
        };

        let result_receiver = self.request_manager.track_request(
            &message,
            RequestId::new(request_id),
            RequestType::Action,
        );
        self.outgoing_message_queue.push_back(message);
        result_receiver
    }

    /// Store (or clear) an auth token fetcher callback and update auth state.
    ///
    /// When a fetcher is provided it is invoked immediately (with
    /// `force_refresh=false`) and stored for future reconnects — on each
    /// websocket reconnect the fetcher is called again with
    /// `force_refresh=true`.
    ///
    /// When `None` is passed the stored fetcher is cleared and auth is unset.
    /// If the fetcher fails, auth is unset rather than left as the previous
    /// user.
    ///
    /// Mutations and actions made before auth changes fail if the connection
    /// is lost before they complete, rather than being resent as another user.
    pub async fn set_auth_fetcher(&mut self, fetcher: Option<AuthTokenFetcher>) {
        match fetcher {
            Some(fetcher) => {
                // Sign out rather than keep the previous user's identity.
                let token = fetcher(false).await.unwrap_or_else(|e| {
                    tracing::error!("Auth token fetcher failed: {e:?}");
                    AuthenticationToken::None
                });
                // Only after the fetch, so dropping this future mid-fetch
                // leaves auth unchanged.
                self.auth_changed_at = self.next_request_id;
                let message = self.state.authenticate(token);
                self.outgoing_message_queue.push_back(message);
                self.state.auth_fetcher = Some(fetcher);
            },
            None => {
                self.auth_changed_at = self.next_request_id;
                self.state.auth_fetcher = None;
                let message = self.state.authenticate(AuthenticationToken::None);
                self.outgoing_message_queue.push_back(message);
            },
        }
    }

    /// Pop the next message from the outgoing message queue.
    ///
    /// Note that this does not *send* the message because the Internal client
    /// has no awareness of websockets. After popping the next message, it is
    /// the caller's responsibility to actually send it.
    pub fn pop_next_message(&mut self) -> Option<ClientMessage> {
        self.outgoing_message_queue.pop_front()
    }

    /// Record that the mutation or action with `request_id` was written to the
    /// WebSocket.
    ///
    /// Call it after writing each popped mutation and action, including a
    /// write that failed partway, since part of the message may have reached
    /// the server. Skip it for a message dropped without being written.
    ///
    /// If the connection is lost, actions marked as sent fail so they aren't
    /// retried, since a retry could run them twice. Mutations, and actions not
    /// marked as sent, are retried.
    pub fn mark_request_sent(&mut self, request_id: SessionRequestSeqNumber) {
        self.request_manager.mark_sent(&RequestId::new(request_id));
    }

    fn observe_timestamp(&mut self, ts: Timestamp) {
        if let Some(max_observed_timestamp) = self.max_observed_timestamp {
            self.max_observed_timestamp = Some(cmp::max(ts, max_observed_timestamp));
        } else {
            self.max_observed_timestamp = Some(ts);
        }
    }

    /// Returns the maximum timestamp observed by the client.
    pub fn max_observed_timestamp(&self) -> Option<Timestamp> {
        self.max_observed_timestamp
    }

    /// Given a message from a Server, update the base state accordingly.
    pub fn receive_message(
        &mut self,
        message: ServerMessage,
    ) -> Result<Option<QueryResults>, ReconnectProtocolReason> {
        match message {
            ServerMessage::Transition { end_version, .. } => {
                self.observe_timestamp(end_version.ts);
                self.remote_query_set.transition(message)?;
                let completed_requests = self
                    .request_manager
                    .remove_and_notify_completed(end_version.ts);
                self.on_query_result_changes(completed_requests);
                return Ok(Some(self.state.latest_results.clone()));
            },
            ServerMessage::MutationResponse {
                request_id,
                result,
                ts,
                log_lines,
            } => {
                for log_line in log_lines.0 {
                    convex_logs!("{}", log_line);
                }

                if let Some(ts) = ts {
                    self.observe_timestamp(ts);
                }
                let request_id = RequestId::new(request_id);
                let completed = self.request_manager.update_request(
                    &request_id,
                    RequestType::Mutation,
                    result.into(),
                    ts,
                )?;
                // Failed mutations complete immediately. A successful one
                // usually completes when the transition at its timestamp
                // arrives, but it may commit at a timestamp the client has
                // already seen a transition for, since the server doesn't
                // order responses before transitions. Roll back the optimistic
                // updates of any mutations that completed now rather than on
                // the next transition.
                let completed_requests = if completed {
                    BTreeSet::from([request_id])
                } else {
                    self.request_manager
                        .remove_and_notify_completed(self.remote_query_set.version.ts)
                };
                if !completed_requests.is_empty()
                    && self.on_query_result_changes(completed_requests)
                {
                    return Ok(Some(self.state.latest_results.clone()));
                }
            },
            ServerMessage::AuthError {
                error_message,
                base_version,
                ..
            } => {
                tracing::error!(
                    "AuthError: {error_message} for identity version {base_version:?}. Restarting \
                     protocol."
                );
                return Err(format!(
                    "AuthError: {error_message} for identity version {base_version:?}"
                ));
            },
            ServerMessage::FatalError { error_message } => {
                tracing::error!("FatalError: {error_message}. Restarting protocol.");
                return Err(format!("FatalError: {error_message}"));
            },
            ServerMessage::ActionResponse {
                request_id,
                result,
                log_lines,
            } => {
                for log_line in log_lines.0 {
                    convex_logs!("{}", log_line);
                }
                let request_id = RequestId::new(request_id);
                self.request_manager.update_request(
                    &request_id,
                    RequestType::Action,
                    result.into(),
                    None,
                )?;
            },
            ServerMessage::Ping => {
                // Do nothing
            },
            ServerMessage::TransitionChunk { .. } => {
                // The Rust client should never receive TransitionChunk messages
                // as this feature is only enabled for npm clients
                return Err("Unexpected TransitionChunk message received".to_string());
            },
        }
        Ok(None)
    }

    /// Grab a snapshot of the latest query results to all subscribed queries.
    pub fn latest_results(&self) -> &QueryResults {
        &self.state.latest_results
    }

    /// Resend all subscribed queries and ongoing mutations. Should be used once
    /// the websocket closes and reconnects.
    ///
    /// Returns the new [`QueryResults`] if rolling back the optimistic updates
    /// of mutations that failed instead of being resent changed any subscribed
    /// query's result.
    #[must_use = "publish the returned results to subscribers"]
    pub async fn resend_ongoing_queries_mutations(&mut self) -> Option<QueryResults> {
        // Clear any stale messages from the queue. During reconnection
        // retries, messages can accumulate from previous failed attempts
        // or from subscription changes made while disconnected. Since
        // restart() rebuilds the full query set and resets version
        // numbers, any pre-existing messages would have stale versions
        // that conflict with the fresh restart messages.
        self.outgoing_message_queue.clear();

        let state_restart_messages = self.state.restart().await;
        let (mut ongoing_mutation_messages, failed_requests) = self
            .request_manager
            .restart(RequestId::new(self.auth_changed_at));

        let state = &self.state;
        self.remote_query_set
            .restart(|query_id| state.query_token(query_id).is_some());
        // Roll back the optimistic updates of mutations that failed rather
        // than being resent.
        let rolled_back_results = (!failed_requests.is_empty()
            && self.on_query_result_changes(failed_requests))
        .then(|| self.state.latest_results.clone());
        for state_restart_message in state_restart_messages {
            self.outgoing_message_queue.push_back(state_restart_message);
        }
        self.outgoing_message_queue
            .append(&mut ongoing_mutation_messages);
        rolled_back_results
    }

    /// Recompute local query results from the server's results and the
    /// optimistic updates that are still pending, dropping the updates of
    /// `completed_requests`.
    ///
    /// Returns whether any subscribed query's result changed.
    fn on_query_result_changes(&mut self, completed_requests: BTreeSet<RequestId>) -> bool {
        let remote_query_results = &self.remote_query_set.remote_query_set;
        let mut query_token_to_value = QueryResultsMap::new();
        for (query_id, result) in remote_query_results.iter() {
            // It's possible that we've already unsubscribed to this query but
            // the server hasn't learned about that yet. If so, ignore this one.
            let Some(query_token) = self.state.query_token(*query_id) else {
                continue;
            };
            let local_query = self
                .state
                .query_set
                .get(&query_token)
                .expect("INTERNAL BUG: Query token exists, but not query.");
            query_token_to_value.insert(
                query_token,
                Query {
                    result: Some(result.clone()),
                    udf_path: local_query.canonicalized_udf_path.clone(),
                    args: local_query.args.clone(),
                },
            );
        }
        let changed_query_tokens = self
            .optimistic_query_results
            .ingest_query_results_from_server(query_token_to_value, &completed_requests);
        self.update_latest_results(changed_query_tokens)
    }

    /// Copy the local results of the given queries into `latest_results`,
    /// skipping queries without subscribers.
    ///
    /// Returns whether any subscribed query's result changed.
    fn update_latest_results(&mut self, changed_query_tokens: BTreeSet<QueryToken>) -> bool {
        let mut changed = false;
        for query_token in changed_query_tokens {
            let Some(local_query) = self.state.query_set.get(&query_token) else {
                continue;
            };
            let query_id = local_query.id;
            let result = self.optimistic_query_results.query_result(&query_token);
            if self.state.latest_results.results.get(&query_id) == result.as_ref() {
                continue;
            }
            let latest_results = &mut self.state.latest_results.results;
            match result {
                Some(result) => latest_results.insert(query_id, result),
                None => latest_results.remove(&query_id),
            };
            changed = true;
        }
        changed
    }

    fn local_query_result(&self, query_id: QueryId) -> Option<FunctionResult> {
        self.optimistic_query_results
            .query_result(&self.state.query_token(query_id)?)
    }
}

/// Macro used for piping UDF logs to a custom formatter that exposes
/// just the log content, without any additional Rust metadata.
#[macro_export]
macro_rules! convex_logs {
    (target: $target:expr, $($arg:tt)+) => {
        tracing::event!(target: "convex_logs", tracing::Level::DEBUG, $($arg)+);
        // Additional custom behavior can be added here
    };
    ($($arg:tt)+) => {
        tracing::event!(target: "convex_logs", tracing::Level::DEBUG, $($arg)+);
        // Additional custom behavior can be added here
    };
}
