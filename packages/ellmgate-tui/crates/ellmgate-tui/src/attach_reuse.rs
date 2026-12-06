use std::time::Duration;

use ellmgate_client::{Client, EngineIncompatible};
use tokio::sync::mpsc;

use crate::state::AppEvent;

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "[::1]"];

fn loopback_http(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return false;
    }
    let host = match authority.strip_prefix('[') {
        Some(bracketed) => match bracketed.split_once(']') {
            Some((inner, port)) if port.is_empty() || port.starts_with(':') => {
                format!("[{inner}]")
            }
            _ => return false,
        },
        None => authority
            .split(':')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase(),
    };
    LOOPBACK_HOSTS.contains(&host.as_str())
}

pub(crate) fn reuse_allowed(explicit_attach: Option<&str>, basic_credentials: bool) -> bool {
    let Some(target) = explicit_attach else {
        return false;
    };
    if target.starts_with(crate::cli::UNIX_SCHEME) {
        return cfg!(unix);
    }
    basic_credentials && loopback_http(target)
}

pub(crate) fn release_build() -> bool {
    !cfg!(debug_assertions)
}

pub(crate) fn attach_permitted(
    release: bool,
    attaching: bool,
    reuse_allowed: bool,
) -> anyhow::Result<()> {
    if release && attaching && !reuse_allowed {
        anyhow::bail!(
            "this managed build attaches only to a unix: socket in a private folder or to a loopback http:// engine started with its password (--password)"
        );
    }
    Ok(())
}

pub(crate) fn engine_session_only(release: bool, attaching: bool) -> bool {
    release && attaching
}

pub(crate) async fn ensure_compatible(client: &Client) -> anyhow::Result<()> {
    match tokio::time::timeout(PROBE_TIMEOUT, client.check_compatible()).await {
        Ok(Ok(info)) => {
            tracing::info!(engine_version = %info.version, "engine api v1 handshake accepted");
            Ok(())
        }
        Ok(Err(error)) if error.downcast_ref::<EngineIncompatible>().is_some() => {
            anyhow::bail!("{error}")
        }
        Ok(Err(error)) => {
            Err(error.context("the Ellmgate engine did not answer its version check"))
        }
        Err(_) => anyhow::bail!("the Ellmgate engine did not answer its version check in time"),
    }
}

async fn engine_signed_in(client: &Client) -> bool {
    match tokio::time::timeout(PROBE_TIMEOUT, client.session_status()).await {
        Ok(Ok(status)) => status.signed_in,
        Ok(Err(_)) | Err(_) => false,
    }
}

pub(crate) async fn probe(client: &Client) -> AppEvent {
    AppEvent::EngineSessionProbed {
        signed_in: engine_signed_in(client).await,
    }
}

pub(crate) fn probe_engine_session(client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let _ = tx.send(probe(&client).await).await;
    });
}

#[cfg(test)]
#[path = "attach_reuse_tests.rs"]
mod tests;
