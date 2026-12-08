use std::{
    ops::Deref,
    pin::Pin,
};

use futures::{
    task,
    Stream,
    StreamExt,
};
use tokio::sync::mpsc;
use tokio_stream::wrappers::{
    errors::BroadcastStreamRecvError,
    BroadcastStream,
};

use crate::{
    base_client::{
        FunctionResult,
        QueryResults,
        SubscriberId,
    },
    client::worker::{
        ClientRequest,
        UnsubscribeRequest,
    },
};
#[cfg(doc)]
use crate::{
    ConvexClient,
    OptimisticLocalStore,
    Value,
};

/// This structure represents a single subscription to a query with args.
/// For convenience, [`QuerySubscription`] also implements
/// [`Stream`]<[`FunctionResult`]>, giving a stream of results to the query.
///
/// **That stream is deprecated and will be removed in a future release.** It
/// only yields results, so it can't say that the query went back to having
/// none, as when an optimistic update sets it to loading. Use
/// [`states`](Self::states()) instead.
///
/// It is returned by [`ConvexClient::subscribe`]. The subscription lives
/// in the active query set for as long as this token stays in scope.
///
/// For a consistent [`QueryResults`] of all your queries, use
/// [`ConvexClient::watch_all()`] instead.
pub struct QuerySubscription {
    pub(super) subscriber_id: SubscriberId,
    pub(super) request_sender: mpsc::UnboundedSender<ClientRequest>,
    pub(super) watch: BroadcastStream<QueryResults>,
    /// This subscriber's result in the newest [`QueryResults`] read from
    /// `watch`, or when [`ConvexClient::subscribe`] returned if none was read
    /// yet. `None` means the query is loading.
    pub(super) current: Option<FunctionResult>,
    /// Whether the [`Stream`]<[`FunctionResult`]> has yet to yield the result
    /// the subscription started with.
    pub(super) yield_initial: bool,
}
impl QuerySubscription {
    /// Returns an identifier for this subscription based on its query and args.
    /// This identifier can be used to find the result within a
    /// [`QuerySetSubscription`] as returned by [`ConvexClient::watch_all()`]
    pub fn id(&self) -> &SubscriberId {
        &self.subscriber_id
    }

    /// Turns this subscription into a [`Stream`]<[`QueryState`]>, which also
    /// says when the query has no result.
    ///
    /// The stream first yields the query's state now, and then yields each
    /// time the state changes: [`QueryState::Loading`] when the query loses
    /// its result, and [`QueryState::Result`] for each result that differs
    /// from the one before.
    ///
    /// ```no_run
    /// # use convex::{ConvexClient, QueryState};
    /// # use futures::StreamExt;
    /// # #[tokio::main]
    /// # async fn main() -> anyhow::Result<()> {
    /// let mut client = ConvexClient::new("https://cool-music-123.convex.cloud").await?;
    /// let mut states = client
    ///     .subscribe("listMessages", maplit::btreemap! {})
    ///     .await?
    ///     .states();
    /// while let Some(state) = states.next().await {
    ///     match state {
    ///         QueryState::Loading => println!("loading"),
    ///         QueryState::Result(result) => println!("{result:?}"),
    ///     }
    /// }
    /// # Ok(())
    /// # }
    /// ```
    pub fn states(self) -> QueryStateStream {
        QueryStateStream {
            subscription: self,
            last_yielded: None,
        }
    }

    /// Reads the next [`QueryResults`] from `watch` into `current`. Returns
    /// `Ready(None)` once the client has shut down.
    fn poll_current(&mut self, cx: &mut task::Context<'_>) -> task::Poll<Option<()>> {
        loop {
            return match self.watch.poll_next_unpin(cx) {
                // Ok to be lagged (skip intermediate values) - since Convex
                // only guarantees a newer value than the previous value.
                task::Poll::Ready(Some(Err(BroadcastStreamRecvError::Lagged(_amt)))) => continue,
                task::Poll::Ready(Some(Ok(map))) => {
                    self.current = map.get(&self.subscriber_id).cloned();
                    task::Poll::Ready(Some(()))
                },
                task::Poll::Ready(None) => task::Poll::Ready(None),
                task::Poll::Pending => task::Poll::Pending,
            };
        }
    }
}
impl std::fmt::Debug for QuerySubscription {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QuerySubscription")
            .field("subscriber_id", &self.subscriber_id)
            .finish()
    }
}
impl Deref for QuerySubscription {
    type Target = SubscriberId;

    fn deref(&self) -> &SubscriberId {
        &self.subscriber_id
    }
}
impl Drop for QuerySubscription {
    fn drop(&mut self) {
        let _ = self
            .request_sender
            .send(ClientRequest::Unsubscribe(UnsubscribeRequest {
                subscriber_id: self.subscriber_id,
            }));
    }
}
impl Stream for QuerySubscription {
    type Item = FunctionResult;

    fn poll_next(
        mut self: Pin<&mut Self>,
        cx: &mut task::Context<'_>,
    ) -> task::Poll<Option<Self::Item>> {
        if std::mem::take(&mut self.yield_initial) {
            if let Some(initial) = self.current.clone() {
                return task::Poll::Ready(Some(initial));
            }
        }
        loop {
            match std::task::ready!(self.poll_current(cx)) {
                Some(()) => {
                    // While the query has no result, keep polling.
                    if let Some(value) = self.current.clone() {
                        return task::Poll::Ready(Some(value));
                    }
                },
                None => return task::Poll::Ready(None),
            }
        }
    }
}

/// What a subscription to a query has to show: a result, or nothing yet.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum QueryState {
    /// The query has no result. The server hasn't sent one yet, or an
    /// optimistic update set the query to loading with
    /// [`OptimisticLocalStore::set_query`].
    Loading,
    /// The query's latest result: a value or an error, from the server or
    /// from an optimistic update.
    Result(FunctionResult),
}

/// A [`Stream`]<[`QueryState`]> of one query subscription, returned by
/// [`QuerySubscription::states`].
///
/// It yields the query's state when first polled and then each change of it,
/// including from a result back to [`QueryState::Loading`]. It never yields
/// the same state twice in a row.
///
/// Like [`QuerySubscription`], it keeps the query subscribed until dropped.
#[derive(Debug)]
pub struct QueryStateStream {
    subscription: QuerySubscription,
    /// The state this stream last yielded, or `None` before the first.
    last_yielded: Option<QueryState>,
}
impl QueryStateStream {
    /// Returns an identifier for this subscription based on its query and
    /// args, like [`QuerySubscription::id`].
    pub fn id(&self) -> &SubscriberId {
        self.subscription.id()
    }

    /// Yields the subscription's state if it differs from the last one
    /// yielded.
    fn changed_state(&mut self) -> Option<QueryState> {
        let state = match &self.subscription.current {
            Some(result) => QueryState::Result(result.clone()),
            None => QueryState::Loading,
        };
        if self.last_yielded.as_ref() == Some(&state) {
            return None;
        }
        self.last_yielded = Some(state.clone());
        Some(state)
    }
}
impl Stream for QueryStateStream {
    type Item = QueryState;

    fn poll_next(
        mut self: Pin<&mut Self>,
        cx: &mut task::Context<'_>,
    ) -> task::Poll<Option<Self::Item>> {
        loop {
            // On the first poll this yields the state `subscribe` returned
            // with, before anything is read from the client's worker.
            if let Some(state) = self.changed_state() {
                return task::Poll::Ready(Some(state));
            }
            if std::task::ready!(self.subscription.poll_current(cx)).is_none() {
                return task::Poll::Ready(None);
            }
        }
    }
}

/// A subscription to a consistent view of multiple queries.
///
/// [`QuerySetSubscription`]
/// implements [`Stream`]<[`QueryResults`]>.
/// Each item in the stream contains a consistent view
/// of the results of all the queries in the query set.
///
/// Queries can be added to the query set via [`ConvexClient::subscribe`].
/// Queries can be removed from the query set via dropping the
/// [`QuerySubscription`] token returned by [`ConvexClient::subscribe`].
///
///
/// [`QueryResults`] is a copy-on-write mapping from [`SubscriberId`] to
/// its latest result [`Value`].
pub struct QuerySetSubscription {
    watch: BroadcastStream<QueryResults>,
}
impl QuerySetSubscription {
    pub(super) fn new(watch: BroadcastStream<QueryResults>) -> Self {
        Self { watch }
    }
}
impl Stream for QuerySetSubscription {
    type Item = QueryResults;

    fn poll_next(
        mut self: Pin<&mut Self>,
        cx: &mut task::Context<'_>,
    ) -> task::Poll<Option<Self::Item>> {
        loop {
            return match self.watch.poll_next_unpin(cx) {
                // Ok to be lagged (skip intermediate values) - since Convex
                // only guarantees a newer value than the previous value.
                task::Poll::Ready(Some(Err(BroadcastStreamRecvError::Lagged(_amt)))) => continue,
                task::Poll::Ready(Some(Ok(map))) => task::Poll::Ready(Some(map)),
                task::Poll::Ready(None) => task::Poll::Ready(None),
                task::Poll::Pending => task::Poll::Pending,
            };
        }
    }
}
