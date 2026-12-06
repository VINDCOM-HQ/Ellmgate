use super::resolve::{Resolution, resolve_or_defer_with};
use crate::outbound::{OutboundNetwork, Route};
use crate::web::fetch::{HostResolver, SystemResolver};
use async_trait::async_trait;
use ellmgate_declarative::{HttpExecutor, MAX_RESPONSE_BYTES, RawResponse, RenderedRequest};
use futures::StreamExt;
use reqwest::Method;
use std::sync::Arc;
use std::time::Duration;

pub struct ReqwestExecutor {
    outbound: OutboundNetwork,
    resolver: Arc<dyn HostResolver>,
}

impl ReqwestExecutor {
    pub fn new() -> Self {
        Self::with_outbound(crate::outbound::current().clone())
    }

    pub fn with_outbound(outbound: OutboundNetwork) -> Self {
        Self {
            outbound,
            resolver: Arc::new(SystemResolver),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_resolver(self, resolver: Arc<dyn HostResolver>) -> Self {
        Self { resolver, ..self }
    }

    async fn exchange(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        deadline: Duration,
    ) -> Result<RawResponse, String> {
        let response = self
            .dispatch(request, allowed_hosts, deadline)
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status().as_u16();
        let field_lines = field_lines(response.headers());
        let body = read_capped(response).await?;
        Ok(RawResponse {
            status,
            field_lines,
            body,
        })
    }

    async fn dispatch(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        deadline: Duration,
    ) -> anyhow::Result<reqwest::Response> {
        let url = reqwest::Url::parse(&request.url)?;
        let host = url
            .host_str()
            .ok_or_else(|| anyhow::anyhow!("url has no host"))?
            .to_string();
        let route = self.outbound.route(&url);
        let resolution = resolve_or_defer_with(&request.url, allowed_hosts, self.resolver.as_ref())
            .await
            .map_err(anyhow::Error::msg)?;
        let builder = self
            .outbound
            .direct_client_builder()
            .redirect(reqwest::redirect::Policy::none());
        let (client, addresses) = match resolution {
            Resolution::Pinned(resolved) => (
                builder
                    .resolve_to_addrs(&resolved.host, &resolved.addresses)
                    .build()?,
                Some(resolved.addresses),
            ),
            Resolution::Unresolved
                if route == Route::Proxy
                    && self.outbound.proxy_resolves_names()
                    && crate::outbound::name_may_go_to_proxy(&host) =>
            {
                (builder.build()?, None)
            }
            Resolution::Unresolved => anyhow::bail!("host resolution failed"),
        };
        let method = Method::from_bytes(request.method.as_str().as_bytes())?;
        let mut builder = client.request(method, url);
        for (name, value) in &request.headers {
            builder = builder.header(name, value);
        }
        if let Some(body) = &request.body {
            builder = builder.body(body.clone());
        }
        let built = builder.build()?;
        Ok(match (route, addresses) {
            (Route::Proxy, Some(addresses)) => {
                crate::outbound::send_pinned(&self.outbound, built, &addresses, deadline).await?
            }
            (Route::Proxy, None) => {
                crate::outbound::send_by_name(&self.outbound, built, deadline).await?
            }
            (Route::Direct, _) => client.execute(built).await?,
        })
    }
}

impl Default for ReqwestExecutor {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl HttpExecutor for ReqwestExecutor {
    async fn send(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        timeout: Duration,
    ) -> Result<RawResponse, String> {
        tokio::time::timeout(timeout, self.exchange(request, allowed_hosts, timeout))
            .await
            .map_err(|_| String::from("the declarative call timed out"))?
    }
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

async fn read_capped(response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| error.to_string())?;
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(String::from(
                "response exceeds the declarative plugin size limit",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
#[path = "reqwest_executor_proxy_tests.rs"]
mod proxy_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_declarative::Method as DeclarativeMethod;

    #[tokio::test]
    async fn response_limit_rejects_oversize_instead_of_returning_partial_success() {
        let small = reqwest::Response::from(axum::http::Response::new(String::from("complete")));
        assert_eq!(read_capped(small).await.unwrap(), b"complete".to_vec());
        let oversized = reqwest::Response::from(axum::http::Response::new(vec![
            b'x';
            MAX_RESPONSE_BYTES
                + 1
        ]));
        assert!(read_capped(oversized).await.is_err());
    }

    #[test]
    fn repeated_response_header_lines_are_all_handed_to_the_executor() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.append("link", "<a>; rel=\"next\"".parse().unwrap());
        headers.append("link", "<b>; rel=\"last\"".parse().unwrap());
        assert_eq!(
            field_lines(&headers),
            vec![
                (String::from("link"), String::from("<a>; rel=\"next\"")),
                (String::from("link"), String::from("<b>; rel=\"last\"")),
            ]
        );
    }

    #[tokio::test]
    async fn private_destinations_fail_before_network_send() {
        let executor = ReqwestExecutor::new();
        let request = RenderedRequest {
            method: DeclarativeMethod::Get,
            url: String::from("http://[::ffff:127.0.0.1]/"),
            headers: Vec::new(),
            body: None,
        };
        let allowed = [String::from("::ffff:127.0.0.1")];
        assert!(
            executor
                .send(&request, &allowed, Duration::from_millis(100))
                .await
                .is_err()
        );
    }
}
