use crate::upstream::{names_this_machine, ConnectError};
use crate::upstream_tls::UpstreamStream;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const MAX_RESPONSE_HEAD_BYTES: usize = 8 * 1024;
const DEFAULT_PROXY_PORT: u16 = 80;
const DEFAULT_TLS_PROXY_PORT: u16 = 443;
const LOCAL_HOSTS: &str = "<local>";
const TUNNEL_VARIABLES: &[&str] = &["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"];
const PLAIN_VARIABLES: &[&str] = &["http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"];
const NO_PROXY_VARIABLES: &[&str] = &["no_proxy", "NO_PROXY"];
const MAX_CREDENTIAL_BYTES: u64 = 4096;
const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[derive(Clone)]
pub struct ProxyEndpoint {
    host: String,
    port: u16,
    authorization: Option<String>,
    secure: bool,
    tls: Option<Arc<rustls::ClientConfig>>,
}

impl PartialEq for ProxyEndpoint {
    fn eq(&self, other: &Self) -> bool {
        self.host == other.host
            && self.port == other.port
            && self.authorization == other.authorization
            && self.secure == other.secure
    }
}

impl Eq for ProxyEndpoint {}

impl std::fmt::Debug for ProxyEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyEndpoint")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("secure", &self.secure)
            .field(
                "authorization",
                &self.authorization.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

fn base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (index, shift) in [18u32, 12, 6, 0].into_iter().enumerate() {
            if index <= chunk.len() {
                out.push(BASE64_ALPHABET[((n >> shift) & 0x3f) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn percent_decode(raw: &str) -> Vec<u8> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let decoded = (bytes[index] == b'%')
            .then(|| raw.get(index + 1..index + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match decoded {
            Some(byte) => {
                out.push(byte);
                index += 3;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    out
}

fn split_authority(authority: &str, default_port: u16) -> Option<(String, u16)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(port) => port.parse().ok()?,
            None if after.is_empty() => default_port,
            None => return None,
        };
        return (!host.is_empty()).then(|| (host.to_string(), port));
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, port.parse().ok()?),
        None => (authority, default_port),
    };
    let valid = !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    valid.then(|| (host.to_ascii_lowercase(), port))
}

fn basic_authorization(userinfo: &str) -> String {
    let (user, password) = userinfo.split_once(':').unwrap_or((userinfo, ""));
    let mut credentials = percent_decode(user);
    credentials.push(b':');
    credentials.extend(percent_decode(password));
    format!("Basic {}", base64(&credentials))
}

impl ProxyEndpoint {
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.bytes().any(|b| b < 0x21 || b == 0x7f) {
            return None;
        }
        let (secure, rest) = match trimmed.split_once("://") {
            Some((scheme, rest)) if scheme.eq_ignore_ascii_case("http") => (false, rest),
            Some((scheme, rest)) if scheme.eq_ignore_ascii_case("https") => (true, rest),
            Some(_) => return None,
            None => (false, trimmed),
        };
        let default_port = if secure {
            DEFAULT_TLS_PROXY_PORT
        } else {
            DEFAULT_PROXY_PORT
        };
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        let (userinfo, host_port) = match authority.rsplit_once('@') {
            Some((userinfo, host_port)) => (Some(userinfo), host_port),
            None => (None, authority),
        };
        let (host, port) = split_authority(host_port, default_port)?;
        if port == 0 {
            return None;
        }
        Some(Self {
            host,
            port,
            authorization: userinfo.filter(|u| !u.is_empty()).map(basic_authorization),
            secure,
            tls: None,
        })
    }

    #[cfg(test)]
    pub fn secure(&self) -> bool {
        self.secure
    }

    fn with_trust(self, trust: &Arc<rustls::ClientConfig>) -> Self {
        Self {
            tls: Some(trust.clone()),
            ..self
        }
    }

    pub fn authorization(&self) -> Option<&str> {
        self.authorization.as_deref()
    }

    pub async fn connect(&self, timeout: Duration) -> Result<UpstreamStream, ConnectError> {
        let tcp = self.connect_tcp(timeout).await?;
        if !self.secure {
            return Ok(UpstreamStream::Plain(tcp));
        }
        let config = self
            .tls
            .clone()
            .or_else(crate::upstream_tls::default_config)
            .ok_or(ConnectError::UpstreamProxyRefused)?;
        let name = rustls::pki_types::ServerName::try_from(self.host.clone())
            .map_err(|_| ConnectError::UpstreamProxyRefused)?;
        let connector = tokio_rustls::TlsConnector::from(config);
        match tokio::time::timeout(timeout, connector.connect(name, tcp)).await {
            Ok(Ok(stream)) => Ok(UpstreamStream::Tls(Box::new(stream))),
            _ => Err(ConnectError::UpstreamProxyRefused),
        }
    }

    async fn connect_tcp(&self, timeout: Duration) -> Result<TcpStream, ConnectError> {
        let addresses: Vec<std::net::SocketAddr> =
            match tokio::net::lookup_host((self.host.as_str(), self.port)).await {
                Ok(found) => found.collect(),
                Err(_) => return Err(ConnectError::ResolveFailed),
            };
        for address in addresses {
            if let Ok(Ok(stream)) = tokio::time::timeout(timeout, TcpStream::connect(address)).await
            {
                return Ok(stream);
            }
        }
        Err(ConnectError::TcpFailed)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NoProxy {
    everything: bool,
    local: bool,
    entries: Vec<String>,
    ranges: Vec<(IpAddr, u8)>,
}

fn parse_range(token: &str) -> Option<(IpAddr, u8)> {
    let (address, bits) = token.split_once('/')?;
    let address: IpAddr = address.trim_matches(['[', ']']).parse().ok()?;
    let bits: u8 = bits.parse().ok()?;
    let limit = if address.is_ipv4() { 32 } else { 128 };
    (bits <= limit).then_some((address, bits))
}

fn in_range(candidate: IpAddr, network: IpAddr, bits: u8) -> bool {
    match (candidate, network) {
        (IpAddr::V4(candidate), IpAddr::V4(network)) => {
            let mask = u32::MAX.checked_shl(32 - u32::from(bits)).unwrap_or(0);
            u32::from(candidate) & mask == u32::from(network) & mask
        }
        (IpAddr::V6(candidate), IpAddr::V6(network)) => {
            let mask = u128::MAX.checked_shl(128 - u32::from(bits)).unwrap_or(0);
            u128::from(candidate) & mask == u128::from(network) & mask
        }
        _ => false,
    }
}

fn bare_host(raw: &str) -> String {
    let lowered = raw.trim().to_ascii_lowercase();
    let unbracketed = match lowered.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or_default().to_string(),
        None => lowered,
    };
    unbracketed.trim_end_matches('.').to_string()
}

fn strip_entry_port(entry: &str) -> &str {
    match entry.rsplit_once(':') {
        Some((host, port))
            if !host.contains(':')
                && !port.is_empty()
                && port.bytes().all(|b| b.is_ascii_digit()) =>
        {
            host
        }
        _ => entry,
    }
}

impl NoProxy {
    pub fn parse(raw: &str) -> Self {
        let mut rules = Self::default();
        for token in raw.split([',', ' ', '\t']) {
            let token = token.trim();
            if token.is_empty() {
                continue;
            }
            if token == "*" {
                rules.everything = true;
                continue;
            }
            if token.eq_ignore_ascii_case(LOCAL_HOSTS) {
                rules.local = true;
                continue;
            }
            if token.contains('/') {
                if let Some(range) = parse_range(token) {
                    rules.ranges.push(range);
                }
                continue;
            }
            let without_wildcard = token.trim_start_matches("*.").trim_start_matches('.');
            let entry = bare_host(strip_entry_port(without_wildcard));
            if !entry.is_empty() && !rules.entries.contains(&entry) {
                rules.entries.push(entry);
            }
        }
        rules
    }

    pub fn matches(&self, host: &str) -> bool {
        if self.everything {
            return true;
        }
        let candidate = bare_host(host);
        if let Ok(address) = candidate.parse::<IpAddr>() {
            if self
                .ranges
                .iter()
                .any(|(network, bits)| in_range(address, *network, *bits))
            {
                return true;
            }
        } else if self.local && !candidate.contains('.') {
            return true;
        }
        self.entries.iter().any(|entry| {
            candidate == *entry
                || (candidate.len() > entry.len()
                    && candidate.ends_with(entry.as_str())
                    && candidate.as_bytes()[candidate.len() - entry.len() - 1] == b'.')
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpstreamProxies {
    tunnel: Option<ProxyEndpoint>,
    plain: Option<ProxyEndpoint>,
    no_proxy: NoProxy,
    resolves_names: bool,
}

impl UpstreamProxies {
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let first_endpoint = |names: &[&str]| {
            names
                .iter()
                .filter_map(|name| lookup(name))
                .find_map(|value| ProxyEndpoint::parse(&value))
        };
        let tunnel = first_endpoint(TUNNEL_VARIABLES);
        let plain = first_endpoint(PLAIN_VARIABLES);
        if tunnel.is_none() && plain.is_none() {
            return None;
        }
        let no_proxy = NO_PROXY_VARIABLES
            .iter()
            .filter_map(|name| lookup(name))
            .find(|value| !value.trim().is_empty())
            .map(|value| NoProxy::parse(&value))
            .unwrap_or_default();
        Some(Self {
            tunnel,
            plain,
            no_proxy,
            resolves_names: false,
        })
    }

    pub fn from_environment() -> Option<Self> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn with_trust(self, trust: Arc<rustls::ClientConfig>) -> Self {
        Self {
            tunnel: self.tunnel.map(|endpoint| endpoint.with_trust(&trust)),
            plain: self.plain.map(|endpoint| endpoint.with_trust(&trust)),
            ..self
        }
    }

    pub fn with_credentials(self, credentials: &str) -> Self {
        let authorization = format!("Basic {}", base64(credentials.as_bytes()));
        let authorise = |endpoint: ProxyEndpoint| ProxyEndpoint {
            authorization: Some(authorization.clone()),
            ..endpoint
        };
        Self {
            tunnel: self.tunnel.map(authorise),
            plain: self.plain.map(authorise),
            ..self
        }
    }

    pub fn with_resolves_names(self, resolves_names: bool) -> Self {
        Self {
            resolves_names,
            ..self
        }
    }

    pub fn resolves_names(&self) -> bool {
        self.resolves_names
    }

    fn bypasses(&self, host: &str) -> bool {
        names_this_machine(host) || self.no_proxy.matches(host)
    }

    pub fn tunnel_for(&self, host: &str) -> Option<&ProxyEndpoint> {
        self.tunnel.as_ref().filter(|_| !self.bypasses(host))
    }

    pub fn plain_for(&self, host: &str) -> Option<&ProxyEndpoint> {
        self.plain.as_ref().filter(|_| !self.bypasses(host))
    }
}

pub fn take_credentials_file(path: &std::path::Path) -> std::io::Result<String> {
    let read = std::fs::symlink_metadata(path).and_then(|metadata| {
        if !metadata.is_file() || metadata.len() > MAX_CREDENTIAL_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "the upstream credential file is not a small regular file",
            ));
        }
        std::fs::read_to_string(path)
    });
    let _ = std::fs::remove_file(path);
    let credentials = read?;
    if !credentials.contains(':') {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "the upstream credential file has no user name separator",
        ));
    }
    Ok(credentials)
}

pub fn authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn connect_request(endpoint: &ProxyEndpoint, host: &str, port: u16) -> String {
    let target = authority(host, port);
    let credentials = endpoint
        .authorization()
        .map(|value| format!("Proxy-Authorization: {value}\r\n"))
        .unwrap_or_default();
    format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{credentials}\r\n")
}

async fn read_response_head<S: AsyncRead + Unpin>(stream: &mut S) -> Option<Vec<u8>> {
    let mut head = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_RESPONSE_HEAD_BYTES {
            return None;
        }
        match stream.read(&mut byte).await {
            Ok(1) => head.push(byte[0]),
            _ => return None,
        }
    }
    Some(head)
}

fn is_success_status(head: &[u8]) -> bool {
    let line = head.split(|b| *b == b'\r').next().unwrap_or_default();
    let mut parts = line.split(|b| *b == b' ');
    let version_ok = parts.next().is_some_and(|v| v.starts_with(b"HTTP/1."));
    let status_ok = parts.next().is_some_and(|code| {
        code.len() == 3 && code[0] == b'2' && code.iter().all(u8::is_ascii_digit)
    });
    version_ok && status_ok
}

pub async fn open_tunnel(
    endpoint: &ProxyEndpoint,
    host: &str,
    port: u16,
    timeout: Duration,
) -> Result<UpstreamStream, ConnectError> {
    let mut stream = endpoint.connect(timeout).await?;
    let request = connect_request(endpoint, host, port);
    let handshake = async {
        stream.write_all(request.as_bytes()).await.ok()?;
        read_response_head(&mut stream).await
    };
    match tokio::time::timeout(timeout, handshake).await {
        Ok(Some(head)) if is_success_status(&head) => Ok(stream),
        _ => Err(ConnectError::UpstreamProxyRefused),
    }
}

pub fn absolute_form_head(
    origin_head: &[u8],
    host: &str,
    port: u16,
    authorization: Option<&str>,
) -> Option<Vec<u8>> {
    let line_end = origin_head.windows(2).position(|w| w == b"\r\n")?;
    let line = std::str::from_utf8(&origin_head[..line_end]).ok()?;
    let mut parts = line.splitn(3, ' ');
    let method = parts.next()?;
    let path = parts.next().filter(|p| p.starts_with('/'))?;
    let version = parts.next()?;
    let target = if port == 80 {
        authority(host, port)
            .rsplit_once(':')
            .map(|(h, _)| h.to_string())?
    } else {
        authority(host, port)
    };
    let mut out = format!("{method} http://{target}{path} {version}\r\n").into_bytes();
    if let Some(value) = authorization {
        out.extend_from_slice(format!("Proxy-Authorization: {value}\r\n").as_bytes());
    }
    out.extend_from_slice(&origin_head[line_end + 2..]);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn credential_url(scheme: &str, user: &str, password: &str, location: &str) -> String {
        [scheme, "://", user, ":", password, "@", location].concat()
    }

    fn lookup(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |name| map.get(name).cloned()
    }

    #[test]
    fn base64_matches_the_rfc_4648_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(b"user:pass"), "dXNlcjpwYXNz");
    }

    #[test]
    fn endpoints_parse_credentials_ports_and_bare_authorities() {
        let full = ProxyEndpoint::parse(&credential_url(
            "http",
            "us%40er",
            "p%3Ass",
            "Proxy.Corp:3128/",
        ))
        .unwrap();
        assert_eq!(full.host, "proxy.corp");
        assert_eq!(full.port, 3128);
        assert_eq!(full.authorization(), Some("Basic dXNAZXI6cDpzcw=="));
        let bare = ProxyEndpoint::parse("proxy.corp:8080").unwrap();
        assert_eq!((bare.host.as_str(), bare.port), ("proxy.corp", 8080));
        assert!(bare.authorization().is_none());
        let default_port = ProxyEndpoint::parse("http://proxy.corp").unwrap();
        assert_eq!(default_port.port, 80);
        let v6 = ProxyEndpoint::parse("http://[::1]:3128").unwrap();
        assert_eq!((v6.host.as_str(), v6.port), ("::1", 3128));
    }

    #[test]
    fn unsupported_or_malformed_endpoints_are_ignored() {
        for raw in [
            "",
            "socks5://proxy:1080",
            "http://proxy:notaport",
            "http://proxy:0",
            "http://pro xy:80",
            "http://proxy\r\n:80",
        ] {
            assert!(ProxyEndpoint::parse(raw).is_none(), "{raw}");
        }
    }

    #[test]
    fn https_endpoints_use_tls_and_port_443_by_default() {
        let default_port = ProxyEndpoint::parse("https://proxy.corp").unwrap();
        assert_eq!(default_port.port, 443);
        assert!(default_port.secure());
        let explicit = ProxyEndpoint::parse("HTTPS://proxy.corp:8443").unwrap();
        assert_eq!(explicit.port, 8443);
        assert!(explicit.secure());
        assert!(!ProxyEndpoint::parse("http://proxy.corp").unwrap().secure());
        assert!(!ProxyEndpoint::parse("proxy.corp:3128").unwrap().secure());
    }

    #[test]
    fn no_proxy_matches_ranges_and_plain_host_names() {
        let rules = NoProxy::parse("10.0.0.0/8, fd00::/8, <local>, 192.0.2.7");
        assert!(rules.matches("10.20.30.40"));
        assert!(rules.matches("[fd12::1]"));
        assert!(rules.matches("intranet"));
        assert!(rules.matches("192.0.2.7"));
        assert!(!rules.matches("11.0.0.1"));
        assert!(!rules.matches("git.corp.example"));
        assert!(!rules.matches("fe80::1"));
        assert!(!NoProxy::parse("<local>").matches("10.1.1.1"));
        assert!(!NoProxy::parse("10.0.0.0/33").matches("10.1.1.1"));
    }

    #[test]
    fn debug_output_never_contains_credentials() {
        let endpoint =
            ProxyEndpoint::parse(&credential_url("http", "alice", "s3cret", "proxy:3128")).unwrap();
        let printed = format!("{endpoint:?}");
        assert!(!printed.contains("s3cret"));
        assert!(!printed.contains(&base64(b"alice:s3cret")));
        assert!(printed.contains("<redacted>"));
    }

    #[test]
    fn no_proxy_matches_domains_subdomains_addresses_and_wildcards() {
        let rules = NoProxy::parse(
            ".corp.example, localhost,127.0.0.1 , *.internal.test,[::1],git.example:8443",
        );
        assert!(rules.matches("corp.example"));
        assert!(rules.matches("git.corp.example"));
        assert!(rules.matches("LOCALHOST."));
        assert!(rules.matches("127.0.0.1"));
        assert!(rules.matches("::1"));
        assert!(rules.matches("a.internal.test"));
        assert!(rules.matches("git.example"));
        assert!(!rules.matches("notcorp.example"));
        assert!(!rules.matches("example.com"));
        assert!(NoProxy::parse("*").matches("anything.test"));
        assert!(!NoProxy::default().matches("anything.test"));
    }

    #[test]
    fn handed_over_credentials_authenticate_both_upstreams() {
        let proxies = UpstreamProxies::from_lookup(lookup(&[
            ("HTTPS_PROXY", "http://proxy.corp:3128"),
            ("HTTP_PROXY", "http://proxy.corp:3128"),
        ]))
        .unwrap()
        .with_credentials("svc:p@ss:w0rd");
        let expected = Some("Basic c3ZjOnBAc3M6dzByZA==");
        assert_eq!(
            proxies.tunnel_for("docs.rs").unwrap().authorization(),
            expected
        );
        assert_eq!(
            proxies.plain_for("docs.rs").unwrap().authorization(),
            expected
        );
    }

    #[test]
    fn the_credential_file_is_read_once_and_removed() {
        let path = std::env::temp_dir().join(format!("enp-credentials-{}", std::process::id()));
        std::fs::write(&path, "svc:p@ss:w0rd").unwrap();
        assert_eq!(take_credentials_file(&path).unwrap(), "svc:p@ss:w0rd");
        assert!(!path.exists());
        assert!(take_credentials_file(&path).is_err());
        std::fs::write(&path, "no-separator").unwrap();
        assert!(take_credentials_file(&path).is_err());
        assert!(!path.exists());
        std::fs::write(&path, "a".repeat(5000) + ":b").unwrap();
        assert!(take_credentials_file(&path).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn environment_selection_follows_the_curl_variable_order() {
        let proxies = UpstreamProxies::from_lookup(lookup(&[
            ("HTTPS_PROXY", "http://tunnel.corp:3128"),
            ("http_proxy", "http://plain.corp:3128"),
            ("NO_PROXY", "intranet.corp"),
        ]))
        .unwrap();
        assert_eq!(proxies.tunnel_for("docs.rs").unwrap().host, "tunnel.corp");
        assert_eq!(proxies.plain_for("docs.rs").unwrap().host, "plain.corp");
        assert!(proxies.tunnel_for("git.intranet.corp").is_none());
        assert!(proxies.plain_for("intranet.corp").is_none());

        let all_only =
            UpstreamProxies::from_lookup(lookup(&[("ALL_PROXY", "http://all.corp:8080")])).unwrap();
        assert_eq!(all_only.tunnel_for("docs.rs").unwrap().host, "all.corp");
        assert_eq!(all_only.plain_for("docs.rs").unwrap().host, "all.corp");

        assert!(all_only.tunnel_for("localhost").is_none());
        assert!(all_only.tunnel_for("127.0.0.1").is_none());
        assert!(all_only.plain_for("[::1]").is_none());

        assert!(!all_only.resolves_names());
        assert!(all_only.clone().with_resolves_names(true).resolves_names());

        assert!(UpstreamProxies::from_lookup(lookup(&[("NO_PROXY", "x")])).is_none());
        assert!(
            UpstreamProxies::from_lookup(lookup(&[("ALL_PROXY", "socks5h://127.0.0.1:1080")]))
                .is_none()
        );
    }

    #[test]
    fn a_connect_request_carries_basic_credentials_and_brackets_ipv6() {
        let endpoint =
            ProxyEndpoint::parse(&credential_url("http", "user", "pass", "proxy:3128")).unwrap();
        assert_eq!(
            connect_request(&endpoint, "docs.rs", 443),
            "CONNECT docs.rs:443 HTTP/1.1\r\nHost: docs.rs:443\r\nProxy-Authorization: Basic dXNlcjpwYXNz\r\n\r\n"
        );
        let anonymous = ProxyEndpoint::parse("proxy:3128").unwrap();
        assert_eq!(
            connect_request(&anonymous, "2001:db8::1", 443),
            "CONNECT [2001:db8::1]:443 HTTP/1.1\r\nHost: [2001:db8::1]:443\r\n\r\n"
        );
    }

    #[test]
    fn only_a_2xx_status_line_opens_a_tunnel() {
        assert!(is_success_status(
            b"HTTP/1.1 200 Connection established\r\n\r\n"
        ));
        assert!(is_success_status(b"HTTP/1.0 200 OK\r\n\r\n"));
        assert!(!is_success_status(
            b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"
        ));
        assert!(!is_success_status(b"HTTP/1.1 2000 nope\r\n\r\n"));
        assert!(!is_success_status(b"SSH-2.0-OpenSSH\r\n\r\n"));
    }

    #[test]
    fn plain_requests_are_rewritten_to_absolute_form_for_the_upstream() {
        let origin = b"GET /a?b=1 HTTP/1.1\r\nHost: docs.rs\r\nAccept: */*\r\n\r\nbody";
        let rewritten =
            absolute_form_head(origin, "docs.rs", 80, Some("Basic dXNlcjpwYXNz")).unwrap();
        assert_eq!(
            String::from_utf8(rewritten).unwrap(),
            "GET http://docs.rs/a?b=1 HTTP/1.1\r\nProxy-Authorization: Basic dXNlcjpwYXNz\r\nHost: docs.rs\r\nAccept: */*\r\n\r\nbody"
        );
        let with_port = absolute_form_head(origin, "docs.rs", 8080, None).unwrap();
        assert!(with_port.starts_with(b"GET http://docs.rs:8080/a?b=1 HTTP/1.1\r\nHost:"));
        assert!(absolute_form_head(b"GET * HTTP/1.1\r\n\r\n", "docs.rs", 80, None).is_none());
        let pinned = String::from_utf8(
            absolute_form_head(
                b"GET /crates HTTP/1.1\r\nHost: docs.rs\r\n\r\n",
                "151.101.1.69",
                80,
                None,
            )
            .unwrap(),
        )
        .unwrap();
        assert!(
            pinned.starts_with("GET http://151.101.1.69/crates HTTP/1.1\r\n"),
            "{pinned}"
        );
        assert!(pinned.contains("Host: docs.rs\r\n"), "{pinned}");
        let pinned_v6 = String::from_utf8(
            absolute_form_head(
                b"GET / HTTP/1.1\r\nHost: docs.rs:8080\r\n\r\n",
                "2a04:4e42::1",
                8080,
                None,
            )
            .unwrap(),
        )
        .unwrap();
        assert!(
            pinned_v6.starts_with("GET http://[2a04:4e42::1]:8080/ HTTP/1.1\r\n"),
            "{pinned_v6}"
        );
        assert!(pinned_v6.contains("Host: docs.rs:8080\r\n"), "{pinned_v6}");
    }
}
