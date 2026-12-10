use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;

use crate::gateway_identity::user_agent;
use crate::outbound::{OutboundNetwork, Route};
use crate::web::error::{FetchFailure, WebError};
use crate::web::policy::{WebPolicy, enforce_url};
use ellmgate_declarative::blocked_ip;

pub const MAX_BODY_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_REDIRECTS: usize = 5;
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);

#[async_trait]
pub trait HostResolver: Send + Sync {
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String>;
}

pub struct SystemResolver;

#[async_trait]
pub trait HopGuard: Send + Sync {
    async fn check(&self, url: &reqwest::Url) -> Result<(), WebError>;
}

pub struct OpenHops;

#[async_trait]
impl HopGuard for OpenHops {
    async fn check(&self, _url: &reqwest::Url) -> Result<(), WebError> {
        Ok(())
    }
}

#[async_trait]
impl HostResolver for SystemResolver {
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        let lookup = tokio::time::timeout(RESOLVE_TIMEOUT, tokio::net::lookup_host((host, port)))
            .await
            .map_err(|_| String::from("timed out"))?
            .map_err(|_| String::from("failed"))?;
        Ok(lookup.collect())
    }
}

#[derive(Debug, Clone)]
pub struct FetchedPage {
    pub final_url: reqwest::Url,
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

pub struct CappedBody {
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

pub async fn read_capped(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<CappedBody, reqwest::Error> {
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        let remaining = limit.saturating_sub(bytes.len());
        if chunk.len() > remaining {
            bytes.extend_from_slice(&chunk[..remaining]);
            return Ok(CappedBody {
                bytes,
                truncated: true,
            });
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(CappedBody {
        bytes,
        truncated: false,
    })
}

#[derive(Clone)]
pub struct Fetcher {
    resolver: Arc<dyn HostResolver>,
    permit_loopback: bool,
    outbound: OutboundNetwork,
}

enum Hop {
    Direct(Option<Vec<SocketAddr>>),
    Proxied(Vec<SocketAddr>),
    ProxiedByName,
}

enum Lookup {
    Literal(SocketAddr),
    Resolved(Vec<SocketAddr>),
    Unresolved(Option<String>),
}

impl Default for Fetcher {
    fn default() -> Self {
        Self::new()
    }
}

pub fn host_label(url: &reqwest::Url) -> String {
    url.host_str()
        .map(|host| {
            host.trim_start_matches('[')
                .trim_end_matches(']')
                .trim_end_matches('.')
                .to_ascii_lowercase()
        })
        .unwrap_or_default()
}

impl Fetcher {
    pub fn new() -> Self {
        Self {
            resolver: Arc::new(SystemResolver),
            permit_loopback: false,
            outbound: crate::outbound::current().clone(),
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn with_outbound(self, outbound: OutboundNetwork) -> Self {
        Self { outbound, ..self }
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn with_resolver(resolver: Arc<dyn HostResolver>) -> Self {
        Self {
            resolver,
            permit_loopback: false,
            outbound: OutboundNetwork::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn permitting_loopback_for_tests(resolver: Arc<dyn HostResolver>) -> Self {
        Self {
            resolver,
            permit_loopback: true,
            outbound: OutboundNetwork::default(),
        }
    }

    fn address_refused(&self, address: IpAddr) -> bool {
        if self.permit_loopback && address.is_loopback() {
            return false;
        }
        blocked_ip(address)
    }

    async fn lookup(&self, url: &reqwest::Url) -> Result<Lookup, WebError> {
        let host = host_label(url);
        let bare = host.trim_matches(['[', ']']);
        let port = url
            .port_or_known_default()
            .ok_or_else(|| WebError::invalid("url", "url must use http or https."))?;
        if let Ok(address) = bare.parse::<IpAddr>() {
            if self.address_refused(address) {
                return Err(WebError::private_address(&host));
            }
            return Ok(Lookup::Literal(SocketAddr::new(address, port)));
        }
        if bare == "localhost" || bare.ends_with(".localhost") {
            if self.permit_loopback {
                return Ok(Lookup::Resolved(vec![SocketAddr::new(
                    IpAddr::from([127, 0, 0, 1]),
                    port,
                )]));
            }
            return Err(WebError::private_address(&host));
        }
        let mut addresses = match self.resolver.resolve(bare, port).await {
            Ok(addresses) => addresses,
            Err(reason) => return Ok(Lookup::Unresolved(Some(reason))),
        };
        addresses.sort();
        addresses.dedup();
        if addresses.is_empty() {
            return Ok(Lookup::Unresolved(None));
        }
        if addresses
            .iter()
            .any(|address| self.address_refused(address.ip()))
        {
            return Err(WebError::private_address(&host));
        }
        Ok(Lookup::Resolved(addresses))
    }

    fn unresolved(url: &reqwest::Url, reason: Option<String>) -> WebError {
        if let Some(reason) = reason {
            tracing::debug!(%reason, host = %host_label(url), "web fetch address lookup failed");
        }
        WebError::fetch_failed(FetchFailure::Unresolved).with_host(&host_label(url))
    }

    pub async fn pinned_addresses(
        &self,
        url: &reqwest::Url,
    ) -> Result<Option<Vec<SocketAddr>>, WebError> {
        match self.lookup(url).await? {
            Lookup::Literal(_) => Ok(None),
            Lookup::Resolved(addresses) => Ok(Some(addresses)),
            Lookup::Unresolved(reason) => Err(Self::unresolved(url, reason)),
        }
    }

    async fn plan_hop(&self, url: &reqwest::Url) -> Result<Hop, WebError> {
        match self.outbound.route(url) {
            Route::Proxy => match self.lookup(url).await? {
                Lookup::Literal(address) => Ok(Hop::Proxied(vec![address])),
                Lookup::Resolved(addresses) => Ok(Hop::Proxied(addresses)),
                Lookup::Unresolved(_) if self.outbound.proxy_resolves_names() => {
                    let host = host_label(url);
                    if crate::outbound::name_may_go_to_proxy(&host) {
                        Ok(Hop::ProxiedByName)
                    } else {
                        Err(WebError::private_address(&host))
                    }
                }
                Lookup::Unresolved(reason) => Err(Self::unresolved(url, reason)),
            },
            Route::Direct => Ok(Hop::Direct(self.pinned_addresses(url).await?)),
        }
    }

    fn direct_client(
        &self,
        url: &reqwest::Url,
        pinned: Option<&[SocketAddr]>,
    ) -> Result<reqwest::Client, WebError> {
        let builder = self
            .outbound
            .direct_client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(user_agent())
            .connect_timeout(Duration::from_secs(10));
        let builder = match (pinned, url.host_str()) {
            (Some(addresses), Some(host)) => builder.resolve_to_addrs(host, addresses),
            _ => builder,
        };
        builder
            .build()
            .map_err(|_| WebError::fetch_failed(FetchFailure::FetchFailed))
    }

    async fn send(
        &self,
        url: &reqwest::Url,
        hop: &Hop,
        accept: &str,
        until: tokio::time::Instant,
    ) -> Result<reqwest::Response, WebError> {
        let deadline = until.saturating_duration_since(tokio::time::Instant::now());
        let unreachable =
            || WebError::fetch_failed(FetchFailure::Unreachable).with_host(&host_label(url));
        match hop {
            Hop::Direct(pinned) => self
                .direct_client(url, pinned.as_deref())?
                .get(url.clone())
                .header(reqwest::header::ACCEPT, accept)
                .header(reqwest::header::ACCEPT_LANGUAGE, "en-AU,en;q=0.9")
                .send()
                .await
                .map_err(|error| {
                    tracing::debug!(error = %error.without_url(), host = %host_label(url), "web fetch request failed");
                    unreachable()
                }),
            Hop::Proxied(_) | Hop::ProxiedByName => {
                let mut request = reqwest::Request::new(reqwest::Method::GET, url.clone());
                let headers = request.headers_mut();
                for (name, value) in [
                    (reqwest::header::ACCEPT, accept),
                    (reqwest::header::ACCEPT_LANGUAGE, "en-AU,en;q=0.9"),
                    (reqwest::header::USER_AGENT, user_agent()),
                ] {
                    let value = reqwest::header::HeaderValue::from_str(value)
                        .map_err(|_| WebError::invalid("format", "the accept header is not valid."))?;
                    headers.insert(name, value);
                }
                let sent = match hop {
                    Hop::Proxied(addresses) => {
                        crate::outbound::send_pinned(&self.outbound, request, addresses, deadline)
                            .await
                    }
                    _ => crate::outbound::send_by_name(&self.outbound, request, deadline).await,
                };
                sent
                    .map_err(|error| {
                        tracing::debug!(%error, host = %host_label(url), "proxied web fetch request failed");
                        unreachable()
                    })
            }
        }
    }

    pub async fn fetch(
        &self,
        policy: &WebPolicy,
        start: &reqwest::Url,
        accept: &str,
        timeout: Duration,
    ) -> Result<FetchedPage, WebError> {
        self.fetch_guarded(policy, start, accept, timeout, &OpenHops)
            .await
    }

    pub async fn fetch_guarded(
        &self,
        policy: &WebPolicy,
        start: &reqwest::Url,
        accept: &str,
        timeout: Duration,
        hops: &dyn HopGuard,
    ) -> Result<FetchedPage, WebError> {
        self.fetch_within(policy, start, accept, timeout, MAX_BODY_BYTES, hops)
            .await
    }

    pub async fn fetch_limited(
        &self,
        policy: &WebPolicy,
        start: &reqwest::Url,
        accept: &str,
        timeout: Duration,
        body_limit: usize,
    ) -> Result<FetchedPage, WebError> {
        self.fetch_within(policy, start, accept, timeout, body_limit, &OpenHops)
            .await
    }

    async fn fetch_within(
        &self,
        policy: &WebPolicy,
        start: &reqwest::Url,
        accept: &str,
        timeout: Duration,
        body_limit: usize,
        hops: &dyn HopGuard,
    ) -> Result<FetchedPage, WebError> {
        let label = host_label(start);
        let until = tokio::time::Instant::now() + timeout;
        let followed = self.follow(policy, start, accept, until, body_limit, hops);
        match tokio::time::timeout_at(until, followed).await {
            Ok(outcome) => outcome,
            Err(_) => Err(WebError::fetch_failed(FetchFailure::Timeout)
                .with_host(&label)
                .with_maximum(timeout.as_secs())),
        }
    }

    async fn follow(
        &self,
        policy: &WebPolicy,
        start: &reqwest::Url,
        accept: &str,
        until: tokio::time::Instant,
        body_limit: usize,
        hops: &dyn HopGuard,
    ) -> Result<FetchedPage, WebError> {
        let mut current = start.clone();
        current.set_fragment(None);
        for _ in 0..=MAX_REDIRECTS {
            enforce_url(policy, &current)?;
            let hop = self.plan_hop(&current).await?;
            let response = self.send(&current, &hop, accept, until).await?;
            let status = response.status();
            if status.is_redirection() {
                current = next_hop(&current, &response)?;
                hops.check(&current).await?;
                continue;
            }
            if !status.is_success() {
                return Err(WebError::fetch_failed(FetchFailure::HttpError)
                    .with_host(&host_label(&current))
                    .with_upstream_status(status.as_u16()));
            }
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_string();
            let final_url = current.clone();
            let body = read_capped(response, body_limit).await.map_err(|_| {
                WebError::fetch_failed(FetchFailure::UnreadableResponse)
                    .with_host(&host_label(&final_url))
            })?;
            return Ok(FetchedPage {
                final_url,
                content_type,
                bytes: body.bytes,
                truncated: body.truncated,
            });
        }
        Err(WebError::fetch_failed(FetchFailure::TooManyRedirects)
            .with_host(&host_label(start))
            .with_maximum(u64::try_from(MAX_REDIRECTS).unwrap_or(u64::MAX)))
    }
}

fn invalid_redirect(current: &reqwest::Url) -> WebError {
    WebError::fetch_failed(FetchFailure::InvalidRedirect).with_host(&host_label(current))
}

fn next_hop(
    current: &reqwest::Url,
    response: &reqwest::Response,
) -> Result<reqwest::Url, WebError> {
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| invalid_redirect(current))?;
    let mut next = current
        .join(location)
        .map_err(|_| invalid_redirect(current))?;
    if next.scheme() != "http" && next.scheme() != "https" {
        return Err(invalid_redirect(current));
    }
    if !next.username().is_empty() || next.password().is_some() {
        return Err(invalid_redirect(current));
    }
    next.set_fragment(None);
    Ok(next)
}

#[cfg(test)]
#[path = "fetch_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "fetch_proxy_tests.rs"]
mod proxy_tests;
