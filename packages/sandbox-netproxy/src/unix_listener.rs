use crate::http_proxy::HttpProxy;
use crate::lifecycle::ShutdownRx;
use crate::socks5_proxy::Socks5Proxy;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::{UnixListener, UnixStream};

pub(crate) const UNIX_SOCKET_MODE: u32 = 0o600;

#[derive(Clone)]
pub enum UnixService {
    Http(Arc<HttpProxy>),
    Socks(Arc<Socks5Proxy>),
}

impl UnixService {
    async fn admit(&self, stream: UnixStream, peer: String) {
        match self {
            Self::Http(proxy) => Arc::clone(proxy).spawn_connection(stream, peer).await,
            Self::Socks(proxy) => Arc::clone(proxy).spawn_connection(stream, peer).await,
        }
    }
}

pub async fn bind(path: &Path) -> std::io::Result<UnixListener> {
    let _ = tokio::fs::remove_file(path).await;
    let listener = UnixListener::bind(path)?;
    if let Err(error) = set_socket_permissions(path, UNIX_SOCKET_MODE).await {
        let _ = tokio::fs::remove_file(path).await;
        return Err(error);
    }
    Ok(listener)
}

pub fn spawn(
    bound: Option<(UnixListener, PathBuf)>,
    service: UnixService,
    shutdown: ShutdownRx,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let Some((listener, path)) = bound else {
            return;
        };
        serve(listener, &path, service, shutdown).await;
    })
}

pub(crate) async fn serve(
    listener: UnixListener,
    path: &Path,
    service: UnixService,
    mut shutdown: ShutdownRx,
) {
    let peer_label = format!("unix:{}", path.display());
    tracing::info!(path = %path.display(), "unix listener ready");
    loop {
        tokio::select! {
            _ = shutdown.changed() => {
                if *shutdown.borrow() { break; }
            }
            accept = listener.accept() => {
                match accept {
                    Ok((stream, _addr)) => service.admit(stream, peer_label.clone()).await,
                    Err(error) => {
                        tracing::warn!(%error, "unix accept failed");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }
    }
    if let Err(error) = tokio::fs::remove_file(path).await {
        tracing::warn!(%error, path = %path.display(), "failed to remove unix socket on shutdown");
    }
}

pub(crate) async fn set_socket_permissions(path: &Path, mode: u32) -> std::io::Result<()> {
    let perms = std::fs::Permissions::from_mode(mode);
    tokio::fs::set_permissions(path, perms).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::allowlist::Allowlist;
    use std::os::unix::fs::MetadataExt;
    use std::sync::atomic::AtomicU64;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn tmp_sock(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("enp-{}-{tag}.sock", std::process::id()))
    }

    fn allowlist(hosts: &[&str]) -> Arc<Allowlist> {
        Arc::new(
            Allowlist::from_args(&hosts.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap(),
        )
    }

    async fn http_service(hosts: &[&str]) -> UnixService {
        UnixService::Http(Arc::new(HttpProxy::new(
            allowlist(hosts),
            crate::test_util::audit_noop().await,
            Arc::new(AtomicU64::new(0)),
            false,
            crate::config::ProxyConfig::new(vec![], false, 0),
            crate::accept_gate::AcceptGate::new(64, 1000),
        )))
    }

    async fn socks_service(hosts: &[&str]) -> UnixService {
        UnixService::Socks(Arc::new(Socks5Proxy::new(
            allowlist(hosts),
            crate::test_util::audit_noop().await,
            Arc::new(AtomicU64::new(0)),
            false,
            crate::config::ProxyConfig::new(vec![], false, 0),
            crate::accept_gate::AcceptGate::new(64, 1000),
        )))
    }

    async fn start(
        path: &Path,
        service: UnixService,
    ) -> (
        tokio::sync::watch::Sender<bool>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = bind(path).await.unwrap();
        let (tx, rx) = tokio::sync::watch::channel(false);
        let handle = spawn(Some((listener, path.to_path_buf())), service, rx);
        (tx, handle)
    }

    #[tokio::test]
    async fn unix_stream_routed_through_allowlist() {
        let path = tmp_sock("allowlist");
        let (tx, handle) = start(&path, http_service(&["allowed.example"]).await).await;

        let mut client = UnixStream::connect(&path).await.unwrap();
        client
            .write_all(b"CONNECT denied.example:443 HTTP/1.1\r\nHost: denied.example:443\r\n\r\n")
            .await
            .unwrap();
        let mut buf = [0u8; 512];
        let n = client.read(&mut buf).await.unwrap();
        let resp = std::str::from_utf8(&buf[..n]).unwrap();
        assert!(resp.starts_with("HTTP/1.1 403"), "unexpected: {resp}");
        assert!(resp.contains("Blocked by sandbox policy"));

        let _ = tx.send(true);
        let _ = tokio::time::timeout(Duration::from_millis(500), handle).await;
        assert!(tokio::fs::metadata(&path).await.is_err());
    }

    #[tokio::test]
    async fn socks_over_a_unix_stream_is_routed_through_the_allowlist() {
        let path = tmp_sock("socks");
        let (tx, handle) = start(&path, socks_service(&["allowed.example"]).await).await;

        let mut client = UnixStream::connect(&path).await.unwrap();
        client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut method = [0u8; 2];
        client.read_exact(&mut method).await.unwrap();
        assert_eq!(method, [0x05, 0x00]);
        let host = b"denied.example";
        let mut request = vec![0x05, 0x01, 0x00, 0x03, host.len() as u8];
        request.extend_from_slice(host);
        request.extend_from_slice(&443u16.to_be_bytes());
        client.write_all(&request).await.unwrap();
        let mut reply = [0u8; 10];
        client.read_exact(&mut reply).await.unwrap();
        assert_eq!(reply[1], 0x02);

        let _ = tx.send(true);
        let _ = tokio::time::timeout(Duration::from_millis(500), handle).await;
    }

    #[tokio::test]
    async fn unix_socket_mode_is_0600() {
        let path = tmp_sock("mode");
        let (tx, handle) = start(&path, http_service(&["localhost"]).await).await;
        let meta = tokio::fs::metadata(&path).await.expect("socket metadata");
        assert_eq!(meta.mode() & 0o777, UNIX_SOCKET_MODE);
        let _ = tx.send(true);
        let _ = tokio::time::timeout(Duration::from_millis(500), handle).await;
    }

    #[tokio::test]
    async fn bind_overwrites_stale_socket() {
        let path = tmp_sock("stale");
        tokio::fs::write(&path, b"stale").await.unwrap();
        let (tx, handle) = start(&path, http_service(&["localhost"]).await).await;
        assert!(UnixStream::connect(&path).await.is_ok());
        let _ = tx.send(true);
        let _ = tokio::time::timeout(Duration::from_millis(500), handle).await;
    }

    #[tokio::test]
    async fn bind_fails_when_the_directory_does_not_exist() {
        let path = std::env::temp_dir()
            .join(format!("ellmgate-netproxy-missing-{}", std::process::id()))
            .join("nested")
            .join("p.sock");
        assert!(bind(&path).await.is_err());
    }
}
