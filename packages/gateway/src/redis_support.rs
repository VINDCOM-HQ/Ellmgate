use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use redis::{ConnectionAddr, IntoConnectionInfo, TlsCertificates};

pub(crate) const REDIS_CA_FILE: &str = "GATEWAY_REDIS_CA_FILE";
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

pub(crate) fn client(url: &str, ca_file: Option<&Path>) -> Result<redis::Client> {
    client_with_policy(url, ca_file, gateway_core::transport_policy::development())
}

fn client_with_policy(
    url: &str,
    ca_file: Option<&Path>,
    development: bool,
) -> Result<redis::Client> {
    let info = url
        .into_connection_info()
        .context("invalid Gateway Redis URL")?;
    ensure!(
        !matches!(&info.addr, ConnectionAddr::TcpTls { insecure: true, .. }),
        "Gateway Redis TLS requires certificate verification"
    );
    ensure!(
        development
            || matches!(
                &info.addr,
                ConnectionAddr::TcpTls {
                    insecure: false,
                    ..
                }
            ),
        "Gateway Redis requires verified TLS outside explicit development"
    );
    if matches!(&info.addr, ConnectionAddr::TcpTls { .. })
        && rustls::crypto::CryptoProvider::get_default().is_none()
    {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let Some(ca_file) = ca_file else {
        return redis::Client::open(info).context("configure Gateway Redis client");
    };
    ensure!(
        matches!(&info.addr, ConnectionAddr::TcpTls { .. }),
        "{REDIS_CA_FILE} requires a rediss:// URL"
    );
    let ca = std::fs::read(ca_file).context("read Gateway Redis CA bundle")?;
    ensure!(!ca.is_empty(), "Gateway Redis CA bundle is empty");
    redis::Client::build_with_tls(
        info,
        TlsCertificates {
            client_tls: None,
            root_cert: Some(ca),
        },
    )
    .context("configure Gateway Redis TLS")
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
