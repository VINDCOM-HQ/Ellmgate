use crate::accept_gate::AcceptGate;
use crate::accept_gate::Permit;
use crate::allowlist::{normalise_host, Allowlist};
use crate::audit::{AuditLog, Event};
use crate::config::ProxyConfig;
use crate::http_proxy::splice_client_upstream;
use crate::lifecycle::ShutdownRx;
use crate::upstream::{connect_filtered, connect_open_egress, ConnectError};
use crate::upstream_tls::UpstreamStream;
use crate::web_gate::{web_admits, WebGateRequest};
use anyhow::Result;
use ellmgate_engine_api::netproxy::{NetproxyEventKind, NetproxyProto};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
#[cfg(test)]
use tokio::net::TcpStream;

const SOCKS5_VER: u8 = 0x05;
const METHOD_NO_AUTH: u8 = 0x00;
const METHOD_NONE_ACCEPTABLE: u8 = 0xFF;

const CMD_CONNECT: u8 = 0x01;
const ATYP_IPV4: u8 = 0x01;
const ATYP_DOMAIN: u8 = 0x03;
const ATYP_IPV6: u8 = 0x04;

const REP_SUCCESS: u8 = 0x00;
const REP_DENIED: u8 = 0x02;
const REP_HOST_UNREACHABLE: u8 = 0x04;
const REP_CMD_UNSUPPORTED: u8 = 0x07;
const REP_ATYP_UNSUPPORTED: u8 = 0x08;

const RESERVED: u8 = 0x00;

pub trait ClientStream: AsyncRead + AsyncWrite + Unpin + Send + 'static {}

impl<T> ClientStream for T where T: AsyncRead + AsyncWrite + Unpin + Send + 'static {}

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REJECTED_CLIENT_DRAIN_TIMEOUT: Duration = Duration::from_millis(500);
const REJECTED_CLIENT_DRAIN_LIMIT: u64 = 64 * 1024;

pub struct Socks5Proxy {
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

impl Socks5Proxy {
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
                        Ok((stream, _peer)) => {
                            if self.audit.is_poisoned() {
                                eprintln!(
                                    "ellmgate-netproxy: audit log poisoned; \
                                     refusing new socks5 connection"
                                );
                                drop(stream);
                                continue;
                            }
                            let Some(permit) = self.gate.try_acquire().await else {
                                self.note_drop().await;
                                drop(stream);
                                continue;
                            };
                            let client_id = self.counter.fetch_add(1, Ordering::Relaxed) + 1;
                            self.audit.emit(
                                Event::new(NetproxyEventKind::Accept)
                                    .proto(NetproxyProto::Socks5)
                                    .client_id(client_id),
                            ).await;
                            Arc::clone(&self).spawn_handler(stream, client_id, permit);
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "socks5 accept failed");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    pub async fn spawn_connection<S: ClientStream>(self: Arc<Self>, stream: S, peer: String) {
        if self.audit.is_poisoned() {
            eprintln!("ellmgate-netproxy: audit log poisoned; refusing new socks5 connection");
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
                    .proto(NetproxyProto::Socks5)
                    .client_id(client_id)
                    .peer(peer),
            )
            .await;
        self.spawn_handler(stream, client_id, permit);
    }

    fn spawn_handler<S: ClientStream>(self: Arc<Self>, stream: S, client_id: u64, permit: Permit) {
        tokio::spawn(async move {
            let lifetime = self.config.max_connection_lifetime;
            let run = async {
                let _ = self.handle(stream, client_id).await;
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
                    .proto(NetproxyProto::Socks5)
                    .reason("rate_or_cap"),
            )
            .await;
    }

    async fn handle<S: ClientStream>(&self, mut stream: S, client_id: u64) -> Result<()> {
        let outcome = tokio::time::timeout(HANDSHAKE_TIMEOUT, async {
            self.do_handshake(&mut stream, client_id).await
        })
        .await;

        match outcome {
            Ok(Ok(Some((up, host_str, port)))) => {
                self.audit
                    .emit(
                        Event::new(NetproxyEventKind::ConnectAllowed)
                            .proto(NetproxyProto::Socks5)
                            .client_id(client_id)
                            .host(&host_str)
                            .port(port),
                    )
                    .await;
                splice_client_upstream(stream, up).await;
            }
            Ok(Ok(None)) => {
                close_rejected_client(&mut stream).await;
            }
            Ok(Err(_)) | Err(_) => {
                self.audit
                    .emit(
                        Event::new(NetproxyEventKind::Error)
                            .proto(NetproxyProto::Socks5)
                            .client_id(client_id)
                            .reason("handshake_failed"),
                    )
                    .await;
            }
        }
        Ok(())
    }

    async fn do_handshake<S: ClientStream>(
        &self,
        s: &mut S,
        client_id: u64,
    ) -> Result<Option<(UpstreamStream, String, u16)>> {
        let mut head = [0u8; 2];
        s.read_exact(&mut head).await?;
        if head[0] != SOCKS5_VER {
            let _ = s.write_all(&[SOCKS5_VER, METHOD_NONE_ACCEPTABLE]).await;
            return Ok(None);
        }
        let nmethods = head[1] as usize;
        let mut methods = vec![0u8; nmethods];
        s.read_exact(&mut methods).await?;
        if !methods.contains(&METHOD_NO_AUTH) {
            let _ = s.write_all(&[SOCKS5_VER, METHOD_NONE_ACCEPTABLE]).await;
            return Ok(None);
        }
        s.write_all(&[SOCKS5_VER, METHOD_NO_AUTH]).await?;

        let mut req_head = [0u8; 4];
        s.read_exact(&mut req_head).await?;
        if req_head[0] != SOCKS5_VER {
            self.reply_err(s, REP_CMD_UNSUPPORTED).await;
            return Ok(None);
        }
        if req_head[1] != CMD_CONNECT {
            self.audit
                .emit(
                    Event::new(NetproxyEventKind::ConnectDenied)
                        .proto(NetproxyProto::Socks5)
                        .client_id(client_id)
                        .reason("cmd_unsupported"),
                )
                .await;
            self.reply_err(s, REP_CMD_UNSUPPORTED).await;
            return Ok(None);
        }

        let atyp = req_head[3];
        let (host_str, port) = match atyp {
            ATYP_IPV4 => {
                let mut octets = [0u8; 4];
                s.read_exact(&mut octets).await?;
                let ip = Ipv4Addr::from(octets);
                let port = read_port(s).await?;
                if !self.config.permits_ip_literals() {
                    self.audit
                        .emit(
                            Event::new(NetproxyEventKind::ConnectDenied)
                                .proto(NetproxyProto::Socks5)
                                .client_id(client_id)
                                .host(ip.to_string())
                                .port(port)
                                .reason("ip_literal_not_permitted"),
                        )
                        .await;
                    self.reply_err(s, REP_DENIED).await;
                    return Ok(None);
                }
                (ip.to_string(), port)
            }
            ATYP_IPV6 => {
                let mut b = [0u8; 16];
                s.read_exact(&mut b).await?;
                let ip = Ipv6Addr::from(b);
                let port = read_port(s).await?;
                if !self.config.permits_ip_literals() {
                    self.audit
                        .emit(
                            Event::new(NetproxyEventKind::ConnectDenied)
                                .proto(NetproxyProto::Socks5)
                                .client_id(client_id)
                                .host(ip.to_string())
                                .port(port)
                                .reason("ip_literal_not_permitted"),
                        )
                        .await;
                    self.reply_err(s, REP_DENIED).await;
                    return Ok(None);
                }
                (ip.to_string(), port)
            }
            ATYP_DOMAIN => {
                let mut len = [0u8; 1];
                s.read_exact(&mut len).await?;
                let mut name = vec![0u8; len[0] as usize];
                s.read_exact(&mut name).await?;
                let raw_str = match std::str::from_utf8(&name) {
                    Ok(s) => s.to_string(),
                    Err(_) => {
                        self.reply_err(s, REP_ATYP_UNSUPPORTED).await;
                        return Ok(None);
                    }
                };
                let port = read_port(s).await?;
                let name_str = match normalise_host(&raw_str) {
                    Ok(n) => n,
                    Err(_) => {
                        self.audit
                            .emit(
                                Event::new(NetproxyEventKind::ConnectDenied)
                                    .proto(NetproxyProto::Socks5)
                                    .client_id(client_id)
                                    .port(port)
                                    .reason("bad_domain"),
                            )
                            .await;
                        self.reply_err(s, REP_DENIED).await;
                        return Ok(None);
                    }
                };
                (name_str, port)
            }
            _ => {
                self.reply_err(s, REP_ATYP_UNSUPPORTED).await;
                return Ok(None);
            }
        };

        if !self.web_admits(s, client_id, &host_str, port).await {
            return Ok(None);
        }
        if atyp == ATYP_DOMAIN && !self.config.open_egress && !self.allowlist.matches(&host_str) {
            self.deny(s, client_id, &host_str, port, "not_in_allowlist")
                .await;
            if !self.deny_log_only {
                return Ok(None);
            }
        }

        let up = match self.connect_upstream(&host_str, port).await {
            Ok(s) => s,
            Err(error) if error.is_policy_denial() => {
                self.audit
                    .emit(
                        Event::new(NetproxyEventKind::ConnectDenied)
                            .proto(NetproxyProto::Socks5)
                            .client_id(client_id)
                            .host(&host_str)
                            .port(port)
                            .reason(error.reason_code()),
                    )
                    .await;
                self.reply_err(s, REP_DENIED).await;
                return Ok(None);
            }
            Err(_) => {
                self.reply_err(s, REP_HOST_UNREACHABLE).await;
                return Ok(None);
            }
        };

        let reply = [
            SOCKS5_VER,
            REP_SUCCESS,
            RESERVED,
            ATYP_IPV4,
            0,
            0,
            0,
            0,
            0,
            0,
        ];
        s.write_all(&reply).await?;

        Ok(Some((up, host_str, port)))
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

    async fn web_admits<S: ClientStream>(
        &self,
        s: &mut S,
        client_id: u64,
        host: &str,
        port: u16,
    ) -> bool {
        let request = WebGateRequest {
            proto: NetproxyProto::Socks5,
            client_id,
            host,
            port,
            deny_log_only: self.deny_log_only,
        };
        if web_admits(&self.config, &self.audit, request)
            .await
            .is_admitted()
        {
            return true;
        }
        self.reply_err(s, REP_DENIED).await;
        false
    }

    async fn deny<S: ClientStream>(
        &self,
        s: &mut S,
        client_id: u64,
        host: &str,
        port: u16,
        reason: &'static str,
    ) {
        self.audit
            .emit(
                Event::new(NetproxyEventKind::ConnectDenied)
                    .proto(NetproxyProto::Socks5)
                    .client_id(client_id)
                    .host(host)
                    .port(port)
                    .reason(reason),
            )
            .await;
        if !self.deny_log_only {
            self.reply_err(s, REP_DENIED).await;
        }
    }

    async fn reply_err<S: ClientStream>(&self, s: &mut S, rep: u8) {
        let reply = [SOCKS5_VER, rep, RESERVED, ATYP_IPV4, 0, 0, 0, 0, 0, 0];
        let _ = s.write_all(&reply).await;
    }
}

async fn close_rejected_client<S: ClientStream>(stream: &mut S) {
    let _ = stream.shutdown().await;
    let mut unread = (&mut *stream).take(REJECTED_CLIENT_DRAIN_LIMIT);
    let mut discard = tokio::io::sink();
    let _ = tokio::time::timeout(
        REJECTED_CLIENT_DRAIN_TIMEOUT,
        tokio::io::copy(&mut unread, &mut discard),
    )
    .await;
}

async fn read_port<S: ClientStream>(s: &mut S) -> std::io::Result<u16> {
    let mut p = [0u8; 2];
    s.read_exact(&mut p).await?;
    Ok(u16::from_be_bytes(p))
}

pub async fn run(
    proxy: Arc<Socks5Proxy>,
    listener: TcpListener,
    shutdown: ShutdownRx,
) -> Result<()> {
    proxy.serve(listener, shutdown).await
}

#[cfg(test)]
#[path = "socks5_proxy_tests.rs"]
mod tests;
