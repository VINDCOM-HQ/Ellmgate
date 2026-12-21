use crate::accept_gate::{AcceptGate, Permit};
use crate::allowlist::{normalise_host, Allowlist};
use crate::audit::{AuditLog, Event};
use crate::config::ProxyConfig;
use crate::http_parse::{
    find_crlfcrlf, is_method_allowed, parse_absolute_uri, parse_head, rewrite_request_head,
    split_host_port, HttpError, ParsedRequest, ReadErr, MAX_HEADER_BYTES, RESP_BAD_GATEWAY,
    RESP_BAD_REQUEST, RESP_FORBIDDEN, RESP_METHOD_NOT_ALLOWED, RESP_TOO_LARGE, RESP_TUNNEL_OK,
};
use crate::lifecycle::ShutdownRx;
use crate::upstream::{
    checked_upstream_target, connect_filtered, connect_open_egress, names_this_machine,
    ConnectError,
};
use crate::upstream_proxy::absolute_form_head;
use crate::upstream_tls::UpstreamStream;
use crate::web_gate::{web_admits, Admission, WebGateRequest};
use crate::web_policy::forbidden_response_with;
use anyhow::Result;
use ellmgate_engine_api::netproxy::{NetproxyEventKind, NetproxyProto};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
#[cfg(test)]
use tokio::net::TcpStream;

const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(10);

pub struct HttpProxy {
    allowlist: Arc<Allowlist>,
    audit: AuditLog,
    counter: Arc<AtomicU64>,
    deny_log_only: bool,
    config: ProxyConfig,
    gate: AcceptGate,
    #[cfg(test)]
    allow_private_upstream: bool,
    #[cfg(test)]
    upstream_override: Option<std::net::SocketAddr>,
}

impl HttpProxy {
    #[cfg(test)]
    pub fn with_upstream_override(self, target: std::net::SocketAddr) -> Self {
        Self {
            upstream_override: Some(target),
            ..self
        }
    }

    pub fn new(
        allowlist: Arc<Allowlist>,
        audit: AuditLog,
        counter: Arc<AtomicU64>,
        deny_log_only: bool,
        config: ProxyConfig,
        gate: AcceptGate,
    ) -> Self {
        Self {
            allowlist,
            audit,
            counter,
            deny_log_only,
            config,
            gate,
            #[cfg(test)]
            allow_private_upstream: false,
            #[cfg(test)]
            upstream_override: None,
        }
    }

    pub async fn serve(
        self: Arc<Self>,
        listener: TcpListener,
        mut shutdown: ShutdownRx,
    ) -> Result<()> {
        loop {
            tokio::select! {
                _ = shutdown.changed() => {
                    if *shutdown.borrow() { return Ok(()); }
                }
                accept = listener.accept() => {
                    match accept {
                        Ok((stream, peer)) => {
                            if self.audit.is_poisoned() {
                                tracing::error!("audit log poisoned; refusing new http connection");
                                drop(stream);
                                continue;
                            }
                            let Some(permit) = self.gate.try_acquire().await else {
                                self.note_drop().await;
                                drop(stream);
                                continue;
                            };
                            let client_id = self.counter.fetch_add(1, Ordering::Relaxed) + 1;
                            self.audit
                                .emit(
                                    Event::new(NetproxyEventKind::Accept)
                                        .proto(NetproxyProto::Http)
                                        .client_id(client_id)
                                        .peer(format!("tcp:{peer}")),
                                )
                                .await;
                            Arc::clone(&self).spawn_handler(stream, client_id, permit);
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "http accept failed");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    pub async fn spawn_connection<S>(self: Arc<Self>, stream: S, peer: String)
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        if self.audit.is_poisoned() {
            tracing::error!("audit log poisoned; refusing new http connection");
            return;
        }
        let Some(permit) = self.gate.try_acquire().await else {
            self.note_drop().await;
            return;
        };
        let client_id = self.counter.fetch_add(1, Ordering::Relaxed) + 1;
        self.audit
            .emit(
                Event::new(NetproxyEventKind::Accept)
                    .proto(NetproxyProto::Http)
                    .client_id(client_id)
                    .peer(peer),
            )
            .await;
        self.spawn_handler(stream, client_id, permit);
    }

    fn spawn_handler<S>(self: Arc<Self>, stream: S, client_id: u64, permit: Permit)
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let this = Arc::clone(&self);
        tokio::spawn(async move {
            let lifetime = this.config.max_connection_lifetime;
            let run = async {
                if let Err(e) = this.handle(stream, client_id).await {
                    this.audit
                        .emit(
                            Event::new(NetproxyEventKind::Error)
                                .proto(NetproxyProto::Http)
                                .client_id(client_id)
                                .reason(e.reason_code()),
                        )
                        .await;
                }
            };
            match lifetime {
                Some(limit) => {
                    let _ = tokio::time::timeout(limit, run).await;
                }
                None => run.await,
            }
            drop(permit);
        });
    }

    async fn note_drop(&self) {
        if !self.gate.claim_drop_log() {
            return;
        }
        self.audit
            .emit(
                Event::new(NetproxyEventKind::AcceptDropped)
                    .proto(NetproxyProto::Http)
                    .reason("rate_or_cap"),
            )
            .await;
    }

    async fn handle<S>(&self, mut stream: S, client_id: u64) -> Result<(), HttpError>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (head, _body_pos) = match tokio::time::timeout(
            REQUEST_READ_TIMEOUT,
            read_request_head(&mut stream),
        )
        .await
        {
            Ok(Ok(x)) => x,
            Ok(Err(e)) => {
                let _ = match e {
                    ReadErr::TooLarge => stream.write_all(RESP_TOO_LARGE).await,
                    _ => stream.write_all(RESP_BAD_REQUEST).await,
                };
                return Err(e.into());
            }
            Err(_) => {
                let _ = stream.write_all(RESP_BAD_REQUEST).await;
                return Err(HttpError::ReadTimeout);
            }
        };

        let parsed = parse_head(&head)?;
        if plaintext_transport_denied(
            &parsed.method,
            ellmgate_engine_api::launch::development_transport(),
        ) {
            self.audit
                .emit(
                    Event::new(NetproxyEventKind::ConnectDenied)
                        .proto(NetproxyProto::Http)
                        .client_id(client_id)
                        .reason("tls_required"),
                )
                .await;
            let _ = stream.write_all(RESP_FORBIDDEN).await;
            return Err(HttpError::MethodNotAllowed);
        }
        match parsed.method.as_str() {
            "CONNECT" => self.handle_connect(stream, client_id, parsed).await,
            m if is_method_allowed(m) => {
                self.handle_absolute(stream, client_id, parsed, head).await
            }
            _ => {
                self.audit
                    .emit(
                        Event::new(NetproxyEventKind::ConnectDenied)
                            .proto(NetproxyProto::Http)
                            .client_id(client_id)
                            .reason("method_not_allowed"),
                    )
                    .await;
                let _ = stream.write_all(RESP_METHOD_NOT_ALLOWED).await;
                Err(HttpError::MethodNotAllowed)
            }
        }
    }

    async fn handle_connect<S>(
        &self,
        mut client: S,
        client_id: u64,
        req: ParsedRequest,
    ) -> Result<(), HttpError>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (raw_host, port) =
            split_host_port(&req.target).ok_or(HttpError::BadRequest("connect_target_invalid"))?;

        let host = match normalise_host(raw_host) {
            Ok(h) => h,
            Err(_) => {
                self.deny(&mut client, client_id, raw_host, port, "bad_domain")
                    .await;
                if !self.deny_log_only {
                    return Ok(());
                }
                raw_host.to_string()
            }
        };

        if !self.admit(&mut client, client_id, &host, port).await {
            return Ok(());
        }

        let upstream = match self.connect_upstream(&host, port).await {
            Ok(s) => s,
            Err(e) => {
                self.refuse_upstream(&mut client, client_id, &host, port, e)
                    .await;
                return Ok(());
            }
        };

        self.audit
            .emit(
                Event::new(NetproxyEventKind::ConnectAllowed)
                    .proto(NetproxyProto::Http)
                    .client_id(client_id)
                    .host(&host)
                    .port(port),
            )
            .await;
        client.write_all(RESP_TUNNEL_OK).await.ok();
        splice_client_upstream(client, upstream).await;
        Ok(())
    }

    async fn handle_absolute<S>(
        &self,
        mut client: S,
        client_id: u64,
        req: ParsedRequest,
        head: Vec<u8>,
    ) -> Result<(), HttpError>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (raw_host, port, path_and_query) = parse_absolute_uri(&req.target)
            .ok_or(HttpError::BadRequest("absolute_uri_required"))?;

        let host = match normalise_host(&raw_host) {
            Ok(h) => h,
            Err(_) => {
                self.deny(&mut client, client_id, &raw_host, port, "bad_domain")
                    .await;
                if !self.deny_log_only {
                    return Ok(());
                }
                raw_host.clone()
            }
        };

        if !self.admit(&mut client, client_id, &host, port).await {
            return Ok(());
        }

        let new_head = match rewrite_request_head(&head, &req, &path_and_query, &host, port) {
            Ok(b) => b,
            Err(_) => {
                let _ = client.write_all(RESP_BAD_REQUEST).await;
                return Err(HttpError::BadRequest("rewrite_failed"));
            }
        };

        let (upstream, new_head) = match self.open_plain_upstream(&host, port, new_head).await {
            Ok(opened) => opened,
            Err(e) => {
                self.refuse_upstream(&mut client, client_id, &host, port, e)
                    .await;
                return Ok(());
            }
        };

        self.audit
            .emit(
                Event::new(NetproxyEventKind::ConnectAllowed)
                    .proto(NetproxyProto::Http)
                    .client_id(client_id)
                    .host(&host)
                    .port(port),
            )
            .await;

        let (client_r, client_w) = tokio::io::split(client);
        let (up_r, mut up_w) = tokio::io::split(upstream);
        if up_w.write_all(&new_head).await.is_err() {
            return Ok(());
        }
        tokio::join!(
            copy_with_idle(client_r, up_w),
            copy_with_idle(up_r, client_w),
        );
        Ok(())
    }

    async fn connect_upstream(
        &self,
        host: &str,
        port: u16,
    ) -> Result<UpstreamStream, ConnectError> {
        #[cfg(test)]
        if let Some(target) = self.upstream_override {
            return TcpStream::connect(target)
                .await
                .map(UpstreamStream::Plain)
                .map_err(|_| ConnectError::TcpFailed);
        }
        if self.config.open_egress {
            return connect_open_egress(&self.config, host, port, UPSTREAM_CONNECT_TIMEOUT).await;
        }
        #[cfg(test)]
        if self.allow_private_upstream {
            return match tokio::time::timeout(
                UPSTREAM_CONNECT_TIMEOUT,
                TcpStream::connect((host, port)),
            )
            .await
            {
                Ok(Ok(s)) => Ok(UpstreamStream::Plain(s)),
                Ok(Err(_)) | Err(_) => Err(ConnectError::TcpFailed),
            };
        }
        connect_filtered(&self.config, host, port, UPSTREAM_CONNECT_TIMEOUT).await
    }

    async fn open_plain_upstream(
        &self,
        host: &str,
        port: u16,
        origin_head: Vec<u8>,
    ) -> Result<(UpstreamStream, Vec<u8>), ConnectError> {
        let endpoint = self
            .config
            .upstream
            .as_ref()
            .and_then(|proxies| proxies.plain_for(host));
        let Some(endpoint) = endpoint else {
            return Ok((self.connect_upstream(host, port).await?, origin_head));
        };
        if (self.config.deny_loopback || self.config.internet_only) && names_this_machine(host) {
            return Err(ConnectError::Loopback);
        }
        let target = match (
            self.config.checks_destinations(),
            self.config.upstream.as_ref(),
        ) {
            (true, Some(proxies)) => {
                checked_upstream_target(proxies, host, port, UPSTREAM_CONNECT_TIMEOUT)
                    .await?
                    .into_iter()
                    .next()
                    .ok_or(ConnectError::ResolveFailed)?
            }
            _ => host.to_string(),
        };
        let head = absolute_form_head(&origin_head, &target, port, endpoint.authorization())
            .ok_or(ConnectError::UpstreamProxyRefused)?;
        Ok((endpoint.connect(UPSTREAM_CONNECT_TIMEOUT).await?, head))
    }

    async fn refuse_upstream<S>(
        &self,
        client: &mut S,
        client_id: u64,
        host: &str,
        port: u16,
        error: ConnectError,
    ) where
        S: AsyncWrite + Unpin,
    {
        if error.is_policy_denial() {
            self.deny(client, client_id, host, port, error.reason_code())
                .await;
            return;
        }
        let _ = client.write_all(RESP_BAD_GATEWAY).await;
        self.audit
            .emit(
                Event::new(NetproxyEventKind::Error)
                    .proto(NetproxyProto::Http)
                    .client_id(client_id)
                    .host(host)
                    .port(port)
                    .reason(error.reason_code()),
            )
            .await;
    }

    async fn admit<S>(&self, client: &mut S, client_id: u64, host: &str, port: u16) -> bool
    where
        S: AsyncWrite + Unpin,
    {
        if !self.config.permits_port(port) {
            self.deny(client, client_id, host, port, "port_not_permitted")
                .await;
            if !self.deny_log_only {
                return false;
            }
        }
        if !self.web_admits(client, client_id, host, port).await {
            return false;
        }
        if !self.config.open_egress && !self.allowlist.matches(host) {
            self.deny(client, client_id, host, port, "not_in_allowlist")
                .await;
            if !self.deny_log_only {
                return false;
            }
        }
        true
    }

    async fn web_admits<S>(&self, client: &mut S, client_id: u64, host: &str, port: u16) -> bool
    where
        S: AsyncWrite + Unpin,
    {
        let request = WebGateRequest {
            proto: NetproxyProto::Http,
            client_id,
            host,
            port,
            deny_log_only: self.deny_log_only,
        };
        match web_admits(&self.config, &self.audit, request).await {
            Admission::Admitted => true,
            Admission::Refused(reason) => {
                let _ = client
                    .write_all(&forbidden_response_with(host, reason.as_ref()))
                    .await;
                false
            }
        }
    }

    async fn deny<S>(
        &self,
        client: &mut S,
        client_id: u64,
        host: &str,
        port: u16,
        reason: &'static str,
    ) where
        S: AsyncWrite + Unpin,
    {
        self.audit
            .emit(
                Event::new(NetproxyEventKind::ConnectDenied)
                    .proto(NetproxyProto::Http)
                    .client_id(client_id)
                    .host(host)
                    .port(port)
                    .reason(reason),
            )
            .await;
        if !self.deny_log_only {
            let _ = client.write_all(RESP_FORBIDDEN).await;
        }
    }
}

async fn read_request_head<S>(stream: &mut S) -> Result<(Vec<u8>, usize), ReadErr>
where
    S: AsyncRead + Unpin,
{
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    loop {
        let n = stream.read(&mut tmp).await.map_err(|_| ReadErr::Io)?;
        if n == 0 {
            return Err(ReadErr::Eof);
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_crlfcrlf(&buf) {
            return Ok((buf, pos + 4));
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err(ReadErr::TooLarge);
        }
    }
}

pub(crate) async fn splice_client_upstream<S, U>(client: S, upstream: U)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    U: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (client_r, client_w) = tokio::io::split(client);
    let (up_r, up_w) = tokio::io::split(upstream);
    tokio::join!(
        copy_with_idle(client_r, up_w),
        copy_with_idle(up_r, client_w),
    );
}

async fn copy_with_idle<R, W>(mut reader: R, mut writer: W)
where
    R: tokio::io::AsyncRead + Unpin,
    W: tokio::io::AsyncWrite + Unpin,
{
    let mut buf = [0u8; 8 * 1024];
    loop {
        let n = match tokio::time::timeout(IDLE_TIMEOUT, reader.read(&mut buf)).await {
            Ok(Ok(0)) | Ok(Err(_)) | Err(_) => break,
            Ok(Ok(n)) => n,
        };
        if writer.write_all(&buf[..n]).await.is_err() {
            break;
        }
    }
    let _ = writer.shutdown().await;
}

pub async fn run(proxy: Arc<HttpProxy>, listener: TcpListener, shutdown: ShutdownRx) -> Result<()> {
    proxy.serve(listener, shutdown).await
}

#[cfg(test)]
#[path = "http_proxy_tests.rs"]
mod tests;

fn plaintext_transport_denied(method: &str, development: bool) -> bool {
    is_method_allowed(method) && !development
}

#[cfg(test)]
mod transport_tests {
    use super::plaintext_transport_denied;

    #[test]
    fn production_refuses_plaintext_forwarding_without_disabling_tunnels() {
        assert!(!plaintext_transport_denied("CONNECT", false));
        assert!(!plaintext_transport_denied("UNKNOWN", false));
        for method in ["GET", "POST", "PUT", "DELETE", "HEAD"] {
            assert!(plaintext_transport_denied(method, false));
            assert!(!plaintext_transport_denied(method, true));
        }
    }
}
