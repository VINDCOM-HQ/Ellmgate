use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use ellmgate_declarative::{
    HttpExecutor, MAX_RESPONSE_BYTES, RawResponse, RenderedRequest, ResolvedHost, check_host,
    screen_addresses,
};
use futures_util::StreamExt;

use crate::network_proxy::ManagedProxy;

const LOCAL_RESOLUTION_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) enum Egress {
    Pinned(ResolvedHost),
    ProxiedPinned(Arc<ManagedProxy>, ResolvedHost),
    ProxiedByName(Arc<ManagedProxy>),
}

pub(super) struct EngineTransport;

async fn local_answers(host: &str, port: u16) -> Option<Vec<SocketAddr>> {
    match tokio::time::timeout(
        LOCAL_RESOLUTION_TIMEOUT,
        tokio::net::lookup_host((host, port)),
    )
    .await
    {
        Ok(Ok(found)) => Some(found.collect()),
        _ => None,
    }
}

pub(super) async fn plan_egress_with(
    raw_url: &str,
    allowed_hosts: &[String],
    snapshot: Option<Arc<ManagedProxy>>,
) -> Result<Egress, String> {
    let target = check_host(raw_url, allowed_hosts)?;
    let screened = match local_answers(&target.host, target.port).await {
        Some(answers) => screen_addresses(&target.host, answers)?,
        None => None,
    };
    match (snapshot, screened) {
        (None, Some(resolved)) => Ok(Egress::Pinned(resolved)),
        (None, None) => Err(String::from("host resolution failed")),
        (Some(proxy), Some(resolved)) => Ok(Egress::ProxiedPinned(proxy, resolved)),
        (Some(proxy), None) if proxy.proxy_resolves_names() => Ok(Egress::ProxiedByName(proxy)),
        (Some(_), None) => Err(String::from("host could not be resolved on this device")),
    }
}

async fn plan_egress(raw_url: &str, allowed_hosts: &[String]) -> Result<Egress, String> {
    let snapshot = reqwest::Url::parse(raw_url)
        .ok()
        .and_then(|url| crate::network_proxy::snapshot_for(&url));
    plan_egress_with(raw_url, allowed_hosts, snapshot).await
}

async fn send_tunnelled(
    rendered: &RenderedRequest,
    timeout: Duration,
    proxy: &ManagedProxy,
    resolved: &ResolvedHost,
) -> Result<RawResponse, String> {
    let url = reqwest::Url::parse(&rendered.url).map_err(|_| String::from("invalid url"))?;
    let trust = Arc::new(
        crate::network_trust::tls_config()
            .map_err(|error| format!("could not create protected HTTP client: {error}"))?,
    );
    let reply = super::tunnel::send(
        proxy,
        super::tunnel::Hop {
            method: rendered.method.as_str(),
            url: &url,
            headers: &rendered.headers,
            body: rendered.body.as_deref().map(str::as_bytes),
            addresses: &resolved.addresses,
            timeout,
            max_body: MAX_RESPONSE_BYTES,
        },
        trust,
    )
    .await?;
    Ok(RawResponse {
        status: reply.status,
        field_lines: reply.headers,
        body: reply.body,
    })
}

async fn read_capped(response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| error.to_string())?;
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(String::from(
                "response exceeds the declarative plugin size limit",
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn field_lines(headers: &reqwest::header::HeaderMap) -> Vec<(String, String)> {
    headers
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect()
}

async fn send_direct(
    rendered: &RenderedRequest,
    timeout: Duration,
    egress: Egress,
) -> Result<RawResponse, String> {
    let builder = match egress {
        Egress::ProxiedPinned(proxy, resolved) => {
            return send_tunnelled(rendered, timeout, &proxy, &resolved).await;
        }
        Egress::Pinned(resolved) => crate::network_proxy::snapshot_builder(None)
            .map(|builder| builder.resolve_to_addrs(&resolved.host, &resolved.addresses)),
        Egress::ProxiedByName(proxy) => crate::network_proxy::snapshot_builder(Some(proxy)),
    }
    .map_err(|error| format!("could not create protected HTTP client: {error}"))?;
    let client = builder
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("could not create protected HTTP client: {error}"))?;
    let method = reqwest::Method::from_bytes(rendered.method.as_str().as_bytes())
        .map_err(|error| error.to_string())?;
    let mut builder = client.request(method, &rendered.url).timeout(timeout);
    for (name, value) in &rendered.headers {
        builder = builder.header(name, value);
    }
    if let Some(body) = &rendered.body {
        builder = builder.body(body.clone());
    }
    let response = builder.send().await.map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let lines = field_lines(response.headers());
    let body = read_capped(response).await?;
    Ok(RawResponse {
        status,
        field_lines: lines,
        body,
    })
}

#[async_trait]
impl HttpExecutor for EngineTransport {
    async fn send(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        timeout: Duration,
    ) -> Result<RawResponse, String> {
        let egress = plan_egress(&request.url, allowed_hosts).await?;
        send_direct(request, timeout, egress).await
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
