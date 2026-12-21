use std::time::Duration;

use anyhow::{Context, Result};
use bytes::Bytes;
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, uuid_v7};
use futures_util::stream::BoxStream;
use reqwest::{Method, StatusCode};
use serde::Serialize;

pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const UNARY_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const LONG_RUNNING_TIMEOUT: Duration = Duration::from_secs(30 * 60);
pub(crate) const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
pub(crate) const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

#[derive(Clone)]
pub(crate) enum Transport {
    Tcp(Result<reqwest::Client, String>),
    #[cfg(unix)]
    Unix(unix_impl::UnixTransport),
}

#[cfg(unix)]
pub(crate) use unix_impl::UnixTransport;

pub(crate) struct ReqBuilder {
    transport: Transport,
    base: String,
    method: Method,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<Bytes>,
    error: Option<anyhow::Error>,
    timeout: Option<Duration>,
}

impl ReqBuilder {
    pub(crate) fn new(
        transport: Transport,
        base: String,
        method: Method,
        path: String,
        headers: Vec<(String, String)>,
    ) -> Self {
        Self {
            transport,
            base,
            method,
            path,
            headers,
            body: None,
            error: None,
            timeout: Some(UNARY_TIMEOUT),
        }
    }

    pub(crate) fn streaming(mut self) -> Self {
        self.timeout = None;
        self
    }

    pub(crate) fn long_running(mut self) -> Self {
        self.timeout = Some(LONG_RUNNING_TIMEOUT);
        self
    }

    pub(crate) fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    pub(crate) fn json<T: Serialize + ?Sized>(mut self, value: &T) -> Self {
        match serde_json::to_vec(value) {
            Ok(bytes) => {
                self.body = Some(Bytes::from(bytes));
                self.headers
                    .push(("content-type".to_string(), "application/json".to_string()));
            }
            Err(err) => {
                self.error = Some(anyhow::Error::new(err).context("serialize request body"));
            }
        }
        self
    }

    pub(crate) fn header(mut self, key: &str, value: &str) -> Self {
        self.headers.push((key.to_string(), value.to_string()));
        self
    }

    pub(crate) fn idempotent(mut self) -> Self {
        match request_id() {
            Ok(key) => self.headers.push((IDEMPOTENCY_KEY_HEADER.to_string(), key)),
            Err(error) => self.error = Some(error),
        }
        self
    }

    pub(crate) fn query(mut self, params: &[(&str, &str)]) -> Self {
        if !params.is_empty() {
            let encoded = params
                .iter()
                .map(|(key, value)| {
                    format!("{}={}", encode_component(key), encode_component(value))
                })
                .collect::<Vec<_>>()
                .join("&");
            self.path
                .push(if self.path.contains('?') { '&' } else { '?' });
            self.path.push_str(&encoded);
        }
        self
    }

    pub(crate) async fn send(self) -> Result<Resp> {
        if let Some(err) = self.error {
            return Err(err);
        }
        let timeout = self.timeout;
        let mut headers = self.headers;
        headers.push((REQUEST_ID_HEADER.to_string(), request_id()?));
        match self.transport {
            Transport::Tcp(client) => {
                let client = client.map_err(anyhow::Error::msg)?;
                let url = format!("{}{}", self.base, self.path);
                let mut request = client.request(self.method, url.clone());
                for (key, value) in headers {
                    request = request.header(key, value);
                }
                if let Some(body) = self.body {
                    request = request.body(body);
                }
                if let Some(timeout) = timeout {
                    request = request.timeout(timeout);
                }
                let response = request
                    .send()
                    .await
                    .with_context(|| format!("request to {url} failed"))?;
                Ok(Resp::Tcp(response))
            }
            #[cfg(unix)]
            Transport::Unix(transport) => {
                let exchange = transport.send(self.method, &self.path, &headers, self.body);
                let response = match timeout {
                    Some(timeout) => {
                        tokio::time::timeout(timeout, exchange)
                            .await
                            .map_err(|_| {
                                anyhow::anyhow!("the local engine did not answer in time")
                            })??
                    }
                    None => exchange.await?,
                };
                Ok(Resp::Unix(response))
            }
        }
    }
}

pub(crate) enum Resp {
    Tcp(reqwest::Response),
    #[cfg(unix)]
    Unix(unix_impl::UnixResponse),
}

impl Resp {
    pub(crate) fn status(&self) -> StatusCode {
        match self {
            Resp::Tcp(response) => response.status(),
            #[cfg(unix)]
            Resp::Unix(response) => response.status(),
        }
    }

    pub(crate) fn header(&self, name: &str) -> Option<String> {
        let value = match self {
            Resp::Tcp(response) => response.headers().get(name),
            #[cfg(unix)]
            Resp::Unix(response) => response.header(name),
        }?;
        value.to_str().ok().map(str::to_string)
    }

    pub(crate) async fn bytes(self) -> Result<Bytes> {
        use futures_util::StreamExt;
        let mut body = Vec::new();
        let mut stream = self.bytes_stream();
        while let Some(chunk) = stream.next().await {
            body.extend_from_slice(&chunk.context("read response body")?);
            if body.len() > MAX_RESPONSE_BYTES {
                anyhow::bail!("the local engine reply is larger than this client accepts");
            }
        }
        Ok(Bytes::from(body))
    }

    pub(crate) fn bytes_stream(
        self,
    ) -> BoxStream<'static, std::result::Result<Bytes, std::io::Error>> {
        use futures_util::StreamExt;
        match self {
            Resp::Tcp(response) => {
                use futures_util::TryStreamExt;
                response
                    .bytes_stream()
                    .map_err(std::io::Error::other)
                    .boxed()
            }
            #[cfg(unix)]
            Resp::Unix(response) => response.into_byte_stream(),
        }
    }
}

pub(crate) fn request_id() -> Result<String> {
    let mut random = [0u8; 10];
    getrandom::getrandom(&mut random).context("create a request id")?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default();
    Ok(uuid_v7(now_ms, random))
}

pub(crate) fn local_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|_| String::from("the local engine HTTP client could not be created"))
}

pub(crate) fn engine_base_url(
    raw: &str,
    allow_loopback_http: bool,
    allow_localhost_alias: bool,
) -> Option<reqwest::Url> {
    if raw.contains('\\') || raw.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return None;
    }
    let (_, destination) = raw.split_once("://")?;
    let authority = destination.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let mut url = reqwest::Url::parse(raw).ok()?;
    url.host()?;
    if url.query().is_some() || url.fragment().is_some() || url.port() == Some(0) {
        return None;
    }
    match url.scheme() {
        "https" => Some(url),
        "http" if allow_loopback_http => {
            let host = match authority.strip_prefix('[') {
                Some(bracketed) => bracketed.split_once(']')?.0,
                None => authority.split(':').next()?,
            };
            if host
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
            {
                return Some(url);
            }
            if allow_localhost_alias && host.eq_ignore_ascii_case("localhost") {
                url.set_host(Some("127.0.0.1")).ok()?;
                return Some(url);
            }
            None
        }
        _ => None,
    }
}

pub(crate) fn encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(unix)]
mod unix_impl {
    use super::{Bytes, Context, Method, Result, StatusCode};
    use futures_util::StreamExt;
    use futures_util::stream::BoxStream;
    use http_body_util::{BodyStream, Full};
    use hyper_util::client::legacy::Client;
    use hyper_util::rt::TokioExecutor;
    use hyperlocal::{UnixConnector, Uri as UnixUri};
    use std::path::PathBuf;
    use std::sync::Arc;

    #[derive(Clone)]
    pub(crate) struct UnixTransport {
        client: Client<UnixConnector, Full<Bytes>>,
        socket: Arc<PathBuf>,
    }

    impl UnixTransport {
        pub(crate) fn new(socket: PathBuf) -> Self {
            let client = Client::builder(TokioExecutor::new()).build(UnixConnector);
            Self {
                client,
                socket: Arc::new(socket),
            }
        }

        pub(crate) async fn send(
            &self,
            method: Method,
            path: &str,
            headers: &[(String, String)],
            body: Option<Bytes>,
        ) -> Result<UnixResponse> {
            let uri: hyper::Uri = UnixUri::new(self.socket.as_path(), path).into();
            let mut builder = hyper::Request::builder()
                .method(method)
                .uri(uri)
                .header(hyper::header::HOST, "localhost");
            for (key, value) in headers {
                builder = builder.header(key.as_str(), value.as_str());
            }
            let request = builder
                .body(Full::new(body.unwrap_or_default()))
                .context("build unix request")?;
            let response = self
                .client
                .request(request)
                .await
                .context("unix socket request failed")?;
            Ok(UnixResponse { inner: response })
        }
    }

    pub(crate) struct UnixResponse {
        inner: hyper::Response<hyper::body::Incoming>,
    }

    impl UnixResponse {
        pub(crate) fn status(&self) -> StatusCode {
            self.inner.status()
        }

        pub(crate) fn header(&self, name: &str) -> Option<&hyper::header::HeaderValue> {
            self.inner.headers().get(name)
        }

        pub(crate) fn into_byte_stream(
            self,
        ) -> BoxStream<'static, std::result::Result<Bytes, std::io::Error>> {
            BodyStream::new(self.inner.into_body())
                .filter_map(|frame| async move {
                    match frame {
                        Ok(frame) => frame.into_data().ok().map(Ok),
                        Err(err) => Some(Err(std::io::Error::other(err))),
                    }
                })
                .boxed()
        }
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
