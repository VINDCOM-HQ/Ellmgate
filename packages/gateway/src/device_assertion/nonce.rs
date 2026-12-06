use async_trait::async_trait;
use redis::aio::ConnectionManager;

use crate::redis_support::{Reservation, reserve_once};

pub const NONCE_TTL_SECONDS: u64 = 660;
const KEY_PREFIX: &str = "ibgw:devassert:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NonceOutcome {
    Fresh,
    Replayed,
    Unavailable,
}

#[async_trait]
pub trait NonceStore: Send + Sync {
    async fn reserve(&self, key: &str) -> NonceOutcome;
}

#[must_use]
pub fn nonce_key(user_key_thumbprint: &[u8; 32], nonce: &str) -> String {
    format!(
        "{KEY_PREFIX}{}:{nonce}",
        crate::wire_format::b64url(user_key_thumbprint)
    )
}

pub struct RedisNonceStore {
    redis: ConnectionManager,
}

impl RedisNonceStore {
    #[must_use]
    pub fn new(redis: ConnectionManager) -> Self {
        Self { redis }
    }
}

#[async_trait]
impl NonceStore for RedisNonceStore {
    async fn reserve(&self, key: &str) -> NonceOutcome {
        match reserve_once(&self.redis, key, NONCE_TTL_SECONDS).await {
            Reservation::Fresh => NonceOutcome::Fresh,
            Reservation::Replayed => NonceOutcome::Replayed,
            Reservation::Unavailable => NonceOutcome::Unavailable,
        }
    }
}

pub struct UnavailableNonceStore;

#[async_trait]
impl NonceStore for UnavailableNonceStore {
    async fn reserve(&self, _key: &str) -> NonceOutcome {
        NonceOutcome::Unavailable
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_replay_window_outlives_the_whole_timestamp_window_with_skew() {
        const { assert!(NONCE_TTL_SECONDS > 2 * 300) };
    }

    #[test]
    fn nonce_keys_are_scoped_to_the_key_thumbprint() {
        assert_eq!(
            nonce_key(&[0u8; 32], "nonce"),
            "ibgw:devassert:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:nonce"
        );
        assert_ne!(nonce_key(&[1u8; 32], "n"), nonce_key(&[2u8; 32], "n"));
    }

    #[tokio::test]
    #[ignore = "requires Redis (GATEWAY_TEST_REDIS_URL)"]
    async fn redis_reserves_a_nonce_once_and_expires_it_after_the_ttl() {
        let url = std::env::var("GATEWAY_TEST_REDIS_URL")
            .unwrap_or_else(|_| "redis://127.0.0.1:6379".to_string());
        let client = redis::Client::open(url).expect("client");
        let manager = ConnectionManager::new(client).await.expect("redis");
        let store = RedisNonceStore::new(manager.clone());
        let key = nonce_key(&[9u8; 32], &uuid::Uuid::new_v4().to_string());
        assert_eq!(store.reserve(&key).await, NonceOutcome::Fresh);
        assert_eq!(store.reserve(&key).await, NonceOutcome::Replayed);
        let mut connection = manager.clone();
        let ttl: i64 = redis::cmd("TTL")
            .arg(&key)
            .query_async(&mut connection)
            .await
            .expect("ttl");
        assert!((NONCE_TTL_SECONDS as i64 - 5..=NONCE_TTL_SECONDS as i64).contains(&ttl));
    }
}
