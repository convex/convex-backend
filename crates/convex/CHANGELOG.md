# Unreleased

- Optimistic updates: `ConvexClient::mutation_with_optimistic_update` applies
  local changes to query results while a mutation is in flight and rolls them
  back once the server's results reflect the mutation, or when it fails. The
  update reads and writes query results through `OptimisticLocalStore`
  (`get_query`, `get_all_queries` returning `OptimisticQuery`, and `set_query`).
  Updates are `OptimisticUpdate` closures and must be `Send + Sync`, so
  `BaseConvexClient` and `ConvexClient` stay `Send + Sync`.
- `QuerySubscription::states()` turns a subscription into a `QueryStateStream`,
  a stream of `QueryState` (`Loading` or `Result(FunctionResult)`) that also
  yields when a query loses its result, as when an optimistic update sets it to
  loading. `QuerySubscription` as a stream of `FunctionResult` behaves as
  before, but is deprecated and will be removed in a future release. Use
  `states()` instead.
- `BaseConvexClient::mutation_with_optimistic_update` returns a
  `StartedMutation` with the mutation's result receiver and the optimistic query
  results to publish.
- `BaseConvexClient::unsubscribe` and `resend_ongoing_queries_mutations` return
  `Option<QueryResults>`: the results to publish if the call changed them.
- `ConvexClient` accepts `subscribe`, `mutation` and `action` requests while the
  WebSocket is disconnected, instead of failing some of them with "channel
  closed". It sends them, in order, once it connects. `subscribe` returns right
  away instead of blocking until the client reconnects. `mutation` and `action`
  still block until the server returns their result. `set_auth` and
  `set_auth_callback` still take effect only once the client has reconnected,
  and requests made after them wait until then.

# 0.11.1

- Fix for testing infra issue in 0.11.0

# 0.11.0 (not published)

- Breaking change: Added the error types `InvalidPathComponentError`,
  `InvalidModulePathError`, and `CanonicalModulePathError` replacing some uses
  of `anyhow::Error`
- Breaking change: Actions that were already sent when the connection drops now
  fail with "Connection lost while action was in flight" instead of being resent
  on reconnect, which could run them twice. If you use `BaseConvexClient`
  directly, call the new `mark_request_sent` after each request is sent.
- Mutations and actions made before an auth change now fail on reconnect instead
  of being resent as the new user. If the auth callback fails, the client signs
  out instead of staying authenticated as the previous user.
- `mutation(...).await` completes only once subscribed queries reflect the write
- Reuse the WebSocket session ID across reconnects, which makes mutation retries
  idempotent (matches TS/JS client)
- Fix a deadlock that could freeze the WebSocket connection, and ignore stale
  messages from the previous connection after a reconnect
- Dependency updates, including security fixes

# 0.10.4

- Optimizations to `check_valid_field_name` in `sync_types`
- Fix for memory leak in query subscriptions
  (<https://github.com/convex/convex-rs/issues/15>)
- Bump rust-version minimum from 1.80.1 to 1.85

# 0.10.3

- Fix for incorrect client state on WebSocket reconnect
- New `set_auth_callback` method on `ConvexClient` to allow token refresh on
  WebSocket reconnect

# 0.10.2

- Fix for deadlock between client and websocket worker tasks
- Update `tokio` dependency

# 0.10.1

- Bump sync_types version and depend on it

# 0.10.0

- Fix for panic in query subscriptions
- Bump rust-version minimum from 1.71.1 to 1.80.1

# 0.9.0

- Add `ConvexClientBuilder` pattern for constructing `ConvexClient`
- Add support for `on_state_change` for handling reconnects.
- Bump rust-version minimum from 1.65.0 to 1.71.1
- Update `url` dependency.

# 0.8.1

Remove native-tls-vendored dependency for tokio-tungstenite. Rely on requested
features instead.

# 0.8.0

- Support for passing through a client_id to ConvexClient
- Dependency upgrades

# 0.7.0

- Several dependency upgrades

# 0.6.0

- Remove support for Set and Map Convex types. These types are deprecated.
- Add comprehensive support for ConvexError with `data` payload as part of the
  `FunctionResult` enum.
- Better support for emitting loglines

# 0.5.0

- Prelim support for ConvexError, encoded into an anyhow::Error. Eventual plan
  is to expose a separate catchable type, but just getting something out
  quickly. PRs accepted!

# 0.4.0

- Expose an alternate cleaner JSON export format on Value. The clean format is
  lossy in some cases (eg both integers and strings are encoded as JSON
  strings).
- Expose native-tls-vendored feature

# 0.3.1

- Fix compilation with `--features=testing`
- Minor syntactic changes to quickstart

# 0.3.0

- Remove `Value::Id` since document IDs are `Value::String`s for Convex
  functions starting from NPM version 0.17
- Minor improvements to convex_chat_client example
- Minor improvements in convex_sync_types

# 0.2.0

- BUGFIX: Client occasionally used to get stuck in a hot loop after network
  disconnect.
- Tweak backoff params for better performance across network disconnect.
- Minor improvements to convex_chat_client example
- Minor fix to running tests
- Bump tokio-tungstenite to 0.18
- Minor improvements in convex_sync_types

# 0.1.2

Yanked and re-released as 0.2.0

# 0.1.1

- Fix race between mutation result and dropping a subscription.
- Minor logging/error message improvements.

# 0.1.0

- Initial release.
- Support for queries, subscriptions, mutations, actions
