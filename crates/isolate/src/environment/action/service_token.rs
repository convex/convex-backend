use std::{
    collections::HashMap,
    sync::Arc,
    time::{
        Duration,
        SystemTime,
    },
};

use ai_gateway_jwt::unverified_expiration;
use anyhow::{
    ensure,
    Context,
};
use common::knobs::GET_SERVICE_TOKEN_GUARANTEED_LIFETIME;

/// Each kind of token has its own audience, so the cache holds one of each.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum ServiceTokenKind {
    AiGateway,
    Integration(String),
}

#[derive(Clone)]
struct CachedServiceToken {
    token: String,
    expires_at: SystemTime,
}

impl CachedServiceToken {
    fn is_reusable(&self, now: SystemTime, guaranteed_lifetime: Duration) -> bool {
        self.expires_at
            .duration_since(now)
            .is_ok_and(|remaining| remaining >= guaranteed_lifetime)
    }
}

type InFlightMint = Arc<tokio::sync::OnceCell<CachedServiceToken>>;

#[derive(Default)]
struct ServiceTokenCacheState {
    tokens: HashMap<ServiceTokenKind, CachedServiceToken>,
    in_flight: HashMap<ServiceTokenKind, InFlightMint>,
}

pub(crate) struct ServiceTokenCache {
    state: parking_lot::Mutex<ServiceTokenCacheState>,
    guaranteed_lifetime: Duration,
}

impl Default for ServiceTokenCache {
    fn default() -> Self {
        Self::new(*GET_SERVICE_TOKEN_GUARANTEED_LIFETIME)
    }
}

impl ServiceTokenCache {
    fn new(guaranteed_lifetime: Duration) -> Self {
        Self {
            state: parking_lot::Mutex::new(ServiceTokenCacheState::default()),
            guaranteed_lifetime,
        }
    }

    /// Concurrent requests for a kind share one mint, while other kinds mint in
    /// parallel. If the mint fails or its caller is cancelled, the next waiter
    /// runs its own, and only the caller whose mint failed sees its error.
    pub(crate) async fn get_or_mint<N, F, Fut>(
        &self,
        kind: ServiceTokenKind,
        now: N,
        mint: F,
    ) -> anyhow::Result<String>
    where
        N: Fn() -> SystemTime,
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = anyhow::Result<String>>,
    {
        let requested_at = now();
        let in_flight = {
            let mut state = self.state.lock();
            if let Some(token) = state.tokens.get(&kind)
                && token.is_reusable(requested_at, self.guaranteed_lifetime)
            {
                return Ok(token.token.clone());
            }
            state.in_flight.entry(kind.clone()).or_default().clone()
        };
        let result = in_flight
            .get_or_try_init(|| self.mint_and_validate(&now, mint))
            .await;
        let mut state = self.state.lock();
        // A later mint for the same kind may already have replaced this one.
        if !state
            .in_flight
            .get(&kind)
            .is_some_and(|current| Arc::ptr_eq(current, &in_flight))
        {
            return Ok(result?.token.clone());
        }
        match result {
            // The first caller to succeed retires the mint.
            Ok(token) => {
                state.in_flight.remove(&kind);
                state.tokens.insert(kind, token.clone());
                Ok(token.token.clone())
            },
            Err(e) => {
                // Waiters still holding the mint retry in it, so the last one
                // retires it. Clones are only made under `state`, so the count
                // can't grow concurrently.
                if Arc::strong_count(&in_flight) == 2 {
                    state.in_flight.remove(&kind);
                }
                Err(e)
            },
        }
    }

    async fn mint_and_validate<N, F, Fut>(
        &self,
        now: &N,
        mint: F,
    ) -> anyhow::Result<CachedServiceToken>
    where
        N: Fn() -> SystemTime,
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = anyhow::Result<String>>,
    {
        let token = mint().await?;
        let expires_at = unverified_expiration(&token)
            .context("Newly minted service token is not a valid JWT")?;
        let remaining_lifetime = expires_at
            .duration_since(now())
            .context("Newly minted service token is already expired")?;
        ensure!(
            remaining_lifetime >= self.guaranteed_lifetime,
            "Newly minted service token does not satisfy the guaranteed lifetime"
        );
        Ok(CachedServiceToken { token, expires_at })
    }
}
