use std::time::Duration;

use redis::aio::{ConnectionManager, ConnectionManagerConfig};

pub const RESPONSE_TIMEOUT: Duration = Duration::from_millis(250);
pub const CONNECTION_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reservation {
    Fresh,
    Replayed,
    Unavailable,
}

#[must_use]
pub fn manager_config() -> ConnectionManagerConfig {
    ConnectionManagerConfig::new()
        .set_response_timeout(RESPONSE_TIMEOUT)
        .set_connection_timeout(CONNECTION_TIMEOUT)
}

pub async fn connect(client: redis::Client) -> redis::RedisResult<ConnectionManager> {
    ConnectionManager::new_with_config(client, manager_config()).await
}

pub async fn reserve_once(redis: &ConnectionManager, key: &str, ttl_seconds: u64) -> Reservation {
    let mut connection = redis.clone();
    let reserved: Result<Option<()>, redis::RedisError> = redis::cmd("SET")
        .arg(key)
        .arg("1")
        .arg("NX")
        .arg("EX")
        .arg(ttl_seconds)
        .query_async(&mut connection)
        .await;
    match reserved {
        Ok(Some(())) => Reservation::Fresh,
        Ok(None) => Reservation::Replayed,
        Err(error) => {
            tracing::warn!(
                event = "redis_reserve",
                timed_out = error.is_timeout(),
                "a single-use reservation could not be recorded"
            );
            Reservation::Unavailable
        }
    }
}

#[cfg(test)]
#[path = "redis_support_tests.rs"]
pub(crate) mod tests;
