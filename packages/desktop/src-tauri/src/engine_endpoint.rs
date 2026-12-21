use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use tauri_plugin_shell::process::CommandChild;
use tokio::task::JoinHandle;

use crate::engine_handshake::{self, Probe};
use crate::engine_launch::{engine_requires_password, release_build, saved_server_url_honoured};
use crate::engine_process::{self, ListenAddress};

const HEALTH_PATH: &str = "/api/v1/system/health";
const MAX_PROBE_BYTES: usize = 16 * 1024;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(3);
const READINESS_POLL: Duration = Duration::from_millis(100);
const ENGINE_USER: &str = "ellmgate";

pub(crate) type Readiness = JoinHandle<Result<String, String>>;

pub(crate) async fn probe(url: &str, password: Option<&str>) -> Probe {
    let Ok(base) = crate::remote_url::secure_remote_url_for(
        url,
        ellmgate_engine_api::launch::development_transport(),
    ) else {
        return Probe::NotReady;
    };
    let loopback = crate::remote_url::is_loopback(&base);
    if password.is_some() && !loopback {
        return Probe::NotReady;
    }
    let Ok(target) = base.join(HEALTH_PATH) else {
        return Probe::NotReady;
    };
    let builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HEALTH_TIMEOUT);
    let builder = if loopback {
        builder.no_proxy()
    } else {
        builder
    };
    let Ok(client) = builder.build() else {
        return Probe::NotReady;
    };
    let request = engine_handshake::house(client.get(target));
    let request = match password {
        Some(secret) => request.basic_auth(ENGINE_USER, Some(secret)),
        None => request,
    };
    let Ok(reply) = request.send().await else {
        return Probe::NotReady;
    };
    let status = reply.status().as_u16();
    let body = crate::remote_url::read_capped(reply, MAX_PROBE_BYTES)
        .await
        .unwrap_or_default();
    engine_handshake::classify(status, &body)
}

pub(crate) async fn engine_responds(url: &str, password: Option<&str>) -> bool {
    probe(url, password).await.is_ready()
}

fn url_host(hostname: Option<&str>) -> String {
    match hostname {
        None | Some("0.0.0.0") => String::from("127.0.0.1"),
        Some("::") => String::from("[::1]"),
        Some(host) if host.contains(':') && !host.starts_with('[') => format!("[{host}]"),
        Some(host) => host.to_owned(),
    }
}

pub(crate) fn endpoint_for(address: &ListenAddress) -> String {
    let scheme = if ellmgate_engine_api::launch::allow_development_http_listener() {
        "http"
    } else {
        "https"
    };
    endpoint_url(address, scheme)
}

fn endpoint_url(address: &ListenAddress, scheme: &str) -> String {
    format!(
        "{scheme}://{}:{}",
        url_host(address.hostname.as_deref()),
        address.port
    )
}

pub(crate) async fn saved_server_url(app: &AppHandle) -> Option<String> {
    if !saved_server_url_honoured(release_build()) {
        return None;
    }
    if let Some(url) = crate::server_preference::read_saved_server_url(app.clone())
        .ok()
        .flatten()
        .filter(|url| {
            crate::remote_url::secure_remote_url_for(
                url,
                ellmgate_engine_api::launch::development_transport(),
            )
            .is_ok()
        })
    {
        return Some(url);
    }
    engine_process::configured_listen_address(app)
        .await
        .map(|address| endpoint_for(&address))
        .filter(|url| {
            crate::remote_url::secure_remote_url_for(
                url,
                ellmgate_engine_api::launch::development_transport(),
            )
            .is_ok()
        })
}

fn offer_retry(app: &AppHandle, url: &str) -> bool {
    const TRY_AGAIN: &str = "Try again";
    let choice = app
        .dialog()
        .message(format!(
            "Ellmgate could not reach the engine at {url}.\n\nTry again, or start a local engine instead?"
        ))
        .title("Engine unreachable")
        .buttons(MessageDialogButtons::OkCancelCustom(
            TRY_AGAIN.to_owned(),
            String::from("Use local engine"),
        ))
        .blocking_show_with_result();
    matches!(choice, MessageDialogResult::Custom(label) if label == TRY_AGAIN)
}

pub(crate) async fn saved_server_confirmed(app: &AppHandle, url: &str) -> Result<bool, String> {
    loop {
        match probe(url, None).await {
            Probe::Ready => return Ok(true),
            Probe::Refused(message) => return Err(message),
            Probe::NotReady => {}
        }
        if !offer_retry(app, url) {
            return Ok(false);
        }
    }
}

async fn spawned_engine_probe(url: &str, password: &str) -> Probe {
    if release_build() {
        engine_requires_password(url, password).await
    } else {
        probe(url, Some(password)).await
    }
}

async fn poll_until_ready(url: String, password: String) -> Result<String, String> {
    loop {
        tokio::time::sleep(READINESS_POLL).await;
        match spawned_engine_probe(&url, &password).await {
            Probe::Ready => return Ok(url),
            Probe::Refused(message) => return Err(message),
            Probe::NotReady => {}
        }
    }
}

#[cfg(not(unix))]
pub(crate) fn launch_on_port(
    app: &AppHandle,
    port: u32,
    password: String,
) -> Result<(CommandChild, Readiness), String> {
    let (child, announced) = engine_process::spawn_on_port(app, port, &password)?;
    let readiness = tokio::spawn(async move {
        let url = announced
            .await
            .map_err(|_| String::from("The engine did not announce a permitted listening URL"))?;
        poll_until_ready(url, password).await
    });
    Ok((child, readiness))
}

#[cfg(unix)]
pub(crate) struct EngineSocket {
    pub(crate) path: std::path::PathBuf,
    pub(crate) engine_pid: Option<u32>,
}

#[cfg(unix)]
pub(crate) async fn launch_on_socket(
    app: &AppHandle,
    password: String,
) -> Result<(CommandChild, Readiness), String> {
    let (child, socket) = engine_process::spawn_on_socket(app)?;
    let guarded_pid = release_build().then(|| child.pid());
    let port = crate::uds_proxy::start(socket.clone(), password.clone(), guarded_pid)
        .await
        .map_err(|_| String::from("Failed to start the desktop loopback proxy"))?;
    use tauri::Manager;
    app.manage(EngineSocket {
        path: socket,
        engine_pid: guarded_pid,
    });
    let url = ellmgate_engine_api::launch::loopback_url(port);
    let readiness = tokio::spawn(poll_until_ready(url, password));
    Ok((child, readiness))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(hostname: Option<&str>, port: u32) -> ListenAddress {
        ListenAddress {
            hostname: hostname.map(str::to_owned),
            port,
        }
    }

    #[test]
    fn wildcard_and_missing_hosts_resolve_to_loopback() {
        assert_eq!(
            endpoint_url(&address(None, 4096), "https"),
            "https://127.0.0.1:4096"
        );
        assert_eq!(
            endpoint_url(&address(Some("0.0.0.0"), 1), "https"),
            "https://127.0.0.1:1"
        );
        assert_eq!(
            endpoint_url(&address(Some("::"), 2), "https"),
            "https://[::1]:2"
        );
    }

    #[test]
    fn ipv6_hosts_are_bracketed_once() {
        assert_eq!(
            endpoint_url(&address(Some("::1"), 3), "https"),
            "https://[::1]:3"
        );
        assert_eq!(
            endpoint_url(&address(Some("[fe80::1]"), 4), "https"),
            "https://[fe80::1]:4"
        );
    }

    #[test]
    fn named_hosts_are_kept() {
        assert_eq!(
            endpoint_url(&address(Some("engine.internal"), 5), "https"),
            "https://engine.internal:5"
        );
    }

    #[test]
    fn an_unparseable_url_is_not_healthy() {
        assert!(!tauri::async_runtime::block_on(engine_responds(
            "not a url",
            None
        )));
    }
}
