//! An AsyncLru that can store multiple types of data at the same time, while
//! still offering type safety.

use std::{
    any::Any,
    collections::HashMap,
    fmt::Debug,
    hash::{
        DefaultHasher,
        Hash,
        Hasher,
    },
    marker::PhantomData,
    sync::Arc,
};

use anyhow::Context as _;
use common::runtime::Runtime;
use futures::FutureExt as _;

use crate::async_lru::{
    AsyncLru,
    SizedValue,
};

pub trait LruKey: Any + Hash + Eq + Clone + Send + Sync + Debug {
    type Value: SizedValue + Send + Sync;
}

/// Only requests for the same key type can share a batch, even when two
/// generators use the same identifier for their fetch.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct BatchKey<K, F>(PhantomData<K>, F);

impl<K: LruKey, F: Any + Hash + Eq + Clone + Send + Sync + Debug> LruKey for BatchKey<K, F> {
    type Value = K::Value;
}

/// Fetch key for [`MultiTypeAsyncLru::get`]. Being private to this module, it
/// can't collide with a caller's batch that uses `K` itself as its fetch key;
/// joining a single-key fetch would leave the batch's other keys unproduced.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct SingleKeyFetch<K>(K);

trait BaseLruKey: Any + Send + Sync + Debug {
    fn eq(&self, other: &dyn BaseLruKey) -> bool;
    fn key_hash(&self) -> u64;
    fn box_clone(&self) -> GenericKey;
}

impl<T: LruKey> BaseLruKey for T {
    fn eq(&self, other: &dyn BaseLruKey) -> bool {
        <dyn Any>::downcast_ref::<Self>(other).is_some_and(|other| self == other)
    }

    fn key_hash(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        self.type_id().hash(&mut hasher);
        self.hash(&mut hasher);
        hasher.finish()
    }

    fn box_clone(&self) -> GenericKey {
        Box::new(self.clone())
    }
}

type GenericKey = Box<dyn BaseLruKey>;

impl Hash for dyn BaseLruKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.key_hash().hash(state)
    }
}

impl PartialEq for dyn BaseLruKey {
    fn eq(&self, other: &Self) -> bool {
        BaseLruKey::eq(self, other)
    }
}

impl Eq for dyn BaseLruKey {}

impl Clone for GenericKey {
    fn clone(&self) -> Self {
        self.box_clone()
    }
}

trait BaseLruValue: Any + SizedValue + Send + Sync {}
impl<T: Any + SizedValue + Send + Sync> BaseLruValue for T {}

#[derive(Clone)]
pub struct MultiTypeAsyncLru<RT: Runtime> {
    inner: AsyncLru<RT, GenericKey, dyn BaseLruValue>,
}

impl<RT: Runtime> MultiTypeAsyncLru<RT> {
    pub fn new(
        rt: RT,
        max_size: u64,
        concurrency: usize,
        queue_size: usize,
        label: &'static str,
    ) -> Self {
        Self {
            inner: AsyncLru::new(rt, max_size, concurrency, queue_size, label),
        }
    }

    pub fn size(&self) -> u64 {
        self.inner.size()
    }

    pub async fn get<Key: LruKey + Clone, V: 'static, F>(
        &self,
        key: &Key,
        value_generator: impl FnOnce() -> F,
    ) -> anyhow::Result<Arc<Key::Value>>
    where
        Arc<Key::Value>: From<V>,
        F: Future<Output = anyhow::Result<V>> + Send + 'static,
    {
        self.get_and_prepopulate(key, || {
            let key = key.clone();
            (
                SingleKeyFetch(key.clone()),
                value_generator().map(|value| Ok([(key, Arc::from(value?))])),
            )
        })
        .await
    }

    /// Like [`AsyncLru::get_and_prepopulate`], with fetches deduplicated by
    /// both `Key`'s type and the fetch key. The batch must include every
    /// requested key that shares that fetch.
    pub async fn get_and_prepopulate<Key, FetchKey, F, Entries>(
        &self,
        key: &Key,
        value_generator: impl FnOnce() -> (FetchKey, F),
    ) -> anyhow::Result<Arc<Key::Value>>
    where
        Key: LruKey,
        FetchKey: Any + Hash + Eq + Clone + Send + Sync + Debug,
        F: Future<Output = anyhow::Result<Entries>> + Send + 'static,
        Entries: IntoIterator<Item = (Key, Arc<Key::Value>)>,
    {
        let result = self
            .inner
            .get_and_prepopulate(key as &dyn BaseLruKey, || {
                let (fetch_key, entries) = value_generator();
                (
                    Box::new(BatchKey::<Key, _>(PhantomData, fetch_key)),
                    entries.map(|entries| {
                        Ok(entries?
                            .into_iter()
                            .map(|(key, value)| {
                                (Box::new(key) as GenericKey, value as Arc<dyn BaseLruValue>)
                            })
                            .collect::<HashMap<_, _>>())
                    }),
                )
            })
            .await?;
        (result as Arc<dyn Any + Send + Sync>)
            .downcast()
            .ok()
            .context("MultiTypeAsyncLru error: cached value was wrong type")
    }
}
