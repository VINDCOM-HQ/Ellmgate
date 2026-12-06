use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, Context, Result};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::{
    CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName,
};
use tokio_rustls::rustls::{ClientConfig, RootCertStore, ServerConfig};
use tokio_rustls::{TlsAcceptor, TlsConnector};

use crate::allowlist::{normalise_host, Allowlist};

const MAX_HEAD_BYTES: usize = 32 * 1024;
const MAX_SCAN_BODY_BYTES: usize = 256 * 1024;
const RESP_FORBIDDEN: &[u8] =
    b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 34\r\n\r\nblocked by web access policy (host)";
const RESP_BLOCKED_SECRET: &[u8] =
    b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 44\r\n\r\nblocked by web access policy (secret detected)";

pub struct MitmCa {
    ca_cert: rcgen::Certificate,
    ca_key: rcgen::KeyPair,
    ca_der: CertificateDer<'static>,
    ca_cert_pem: String,
    leaf_cache: Mutex<HashMap<String, Arc<ServerConfig>>>,
    upstream: Arc<ClientConfig>,
}

impl MitmCa {
    pub fn from_pem(ca_cert_pem: &str, ca_key_pem: &str) -> Result<Self> {
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();

        let ca_key = rcgen::KeyPair::from_pem(ca_key_pem).context("parsing CA key")?;
        let ca_params =
            rcgen::CertificateParams::from_ca_cert_pem(ca_cert_pem).context("parsing CA cert")?;
        let ca_cert = ca_params
            .self_signed(&ca_key)
            .context("reconstructing CA cert for signing")?;

        let mut reader = ca_cert_pem.as_bytes();
        let ca_der = rustls_pemfile::certs(&mut reader)
            .next()
            .ok_or_else(|| anyhow!("no certificate in CA PEM"))??;

        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let upstream = ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();

        Ok(Self {
            ca_cert,
            ca_key,
            ca_der,
            ca_cert_pem: ca_cert_pem.to_string(),
            leaf_cache: Mutex::new(HashMap::new()),
            upstream: Arc::new(upstream),
        })
    }

    pub fn generate_ephemeral() -> Result<Self> {
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();

        let mut params =
            rcgen::CertificateParams::new(Vec::new()).context("building ephemeral CA params")?;
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "Ellmgate Sandbox Inspection CA");
        let ca_key = rcgen::KeyPair::generate().context("generating ephemeral CA key")?;
        let ca_cert = params
            .self_signed(&ca_key)
            .context("self-signing ephemeral CA")?;
        Self::from_pem(&ca_cert.pem(), &ca_key.serialize_pem())
    }

    pub fn ca_cert_pem(&self) -> &str {
        &self.ca_cert_pem
    }

    fn server_config_for(&self, host: &str) -> Result<Arc<ServerConfig>> {
        if let Some(cfg) = self.lock_leaf_cache()?.get(host) {
            return Ok(cfg.clone());
        }
        let leaf_key = rcgen::KeyPair::generate()?;
        let mut params = rcgen::CertificateParams::new(vec![host.to_string()])?;
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, host);
        let leaf = params.signed_by(&leaf_key, &self.ca_cert, &self.ca_key)?;
        let key_der: PrivateKeyDer<'static> =
            PrivatePkcs8KeyDer::from(leaf_key.serialize_der()).into();
        let chain = vec![leaf.der().clone(), self.ca_der.clone()];
        let mut cfg = ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(chain, key_der)?;
        cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
        let cfg = Arc::new(cfg);
        self.lock_leaf_cache()?
            .insert(host.to_string(), cfg.clone());
        Ok(cfg)
    }

    fn lock_leaf_cache(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, Arc<ServerConfig>>>> {
        self.leaf_cache
            .lock()
            .map_err(|_| anyhow!("leaf certificate cache lock poisoned"))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum MitmOutcome {
    Forwarded,
    DeniedHost,
    DeniedSecret,
}

pub async fn mitm<S>(
    ca: &MitmCa,
    client: S,
    connect_host: &str,
    upstream_tcp: TcpStream,
    allowlist: &Allowlist,
    block_secrets: bool,
) -> Result<MitmOutcome>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let server_config = ca.server_config_for(connect_host)?;
    let acceptor = TlsAcceptor::from(server_config);
    let mut client_tls = acceptor
        .accept(client)
        .await
        .context("client TLS handshake")?;

    let (head, mut leftover) = read_head(&mut client_tls).await?;
    let request = ParsedRequest::parse(&head)?;

    let host_allowed = match request.host.as_deref() {
        Some(host_hdr) => {
            let host_only = host_hdr.split(':').next().unwrap_or(host_hdr);
            match normalise_host(host_only) {
                Ok(norm) => allowlist.matches(&norm),
                Err(_) => false,
            }
        }
        None => false,
    };
    if !host_allowed {
        let _ = client_tls.write_all(RESP_FORBIDDEN).await;
        return Ok(MitmOutcome::DeniedHost);
    }

    let body = read_body(&mut client_tls, request.content_length, &mut leftover).await?;

    if block_secrets {
        let mut buf = head.clone();
        buf.extend_from_slice(&body);
        if secrets::contains_secret(&String::from_utf8_lossy(&buf)) {
            let _ = client_tls.write_all(RESP_BLOCKED_SECRET).await;
            return Ok(MitmOutcome::DeniedSecret);
        }
    }

    let connector = TlsConnector::from(ca.upstream.clone());
    let server_name = ServerName::try_from(connect_host.to_string())
        .map_err(|_| anyhow!("invalid upstream name"))?;
    let mut upstream_tls = connector
        .connect(server_name, upstream_tcp)
        .await
        .context("upstream TLS handshake")?;

    upstream_tls.write_all(&head).await?;
    if !body.is_empty() {
        upstream_tls.write_all(&body).await?;
    }
    upstream_tls.flush().await?;

    tokio::io::copy(&mut upstream_tls, &mut client_tls)
        .await
        .ok();
    Ok(MitmOutcome::Forwarded)
}

async fn read_head<S>(stream: &mut S) -> Result<(Vec<u8>, Vec<u8>)>
where
    S: AsyncRead + Unpin,
{
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(idx) = find_crlfcrlf(&buf) {
            let split = idx + 4;
            let leftover = buf.split_off(split);
            return Ok((buf, leftover));
        }
        if buf.len() > MAX_HEAD_BYTES {
            return Err(anyhow!("request head exceeds limit"));
        }
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Err(anyhow!("client closed before request head"));
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

async fn read_body<S>(
    stream: &mut S,
    content_length: Option<usize>,
    leftover: &mut Vec<u8>,
) -> Result<Vec<u8>>
where
    S: AsyncRead + Unpin,
{
    let want = match content_length {
        Some(len) => len.min(MAX_SCAN_BODY_BYTES),
        None => return Ok(std::mem::take(leftover)),
    };
    let mut body = std::mem::take(leftover);
    let mut chunk = [0u8; 8192];
    while body.len() < want {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    Ok(body)
}

fn find_crlfcrlf(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

struct ParsedRequest {
    host: Option<String>,
    content_length: Option<usize>,
}

impl ParsedRequest {
    fn parse(head: &[u8]) -> Result<Self> {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut req = httparse::Request::new(&mut headers);
        req.parse(head).map_err(|_| anyhow!("malformed request"))?;
        let mut host = None;
        let mut content_length = None;
        for h in req.headers.iter() {
            if h.name.eq_ignore_ascii_case("host") {
                host = std::str::from_utf8(h.value).ok().map(str::to_string);
            } else if h.name.eq_ignore_ascii_case("content-length") {
                content_length = std::str::from_utf8(h.value)
                    .ok()
                    .and_then(|v| v.trim().parse().ok());
            }
        }
        Ok(Self {
            host,
            content_length,
        })
    }
}

mod secrets {
    use regex::RegexSet;
    use std::sync::OnceLock;

    const SECRET_PATTERNS: [&str; 6] = [
        r"AKIA[0-9A-Z]{16}",
        r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----",
        r"gh[pousr]_[A-Za-z0-9]{36,}",
        r"xox[baprs]-[A-Za-z0-9-]{10,}",
        r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
        r"(?i)(?:api[_-]?key|secret|password|access[_-]?token|bearer)\s*[:=]\s*[A-Za-z0-9_\-]{16,}",
    ];

    static PATTERNS: OnceLock<Result<RegexSet, regex::Error>> = OnceLock::new();

    fn patterns() -> Result<&'static RegexSet, &'static regex::Error> {
        PATTERNS
            .get_or_init(|| RegexSet::new(SECRET_PATTERNS))
            .as_ref()
    }

    pub fn contains_secret(text: &str) -> bool {
        patterns().map_or(true, |set| set.is_match(text))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn detects_aws_key() {
            assert!(contains_secret("token AKIAIOSFODNN7EXAMPLE here"));
        }

        #[test]
        fn detects_private_key() {
            assert!(contains_secret("-----BEGIN RSA PRIVATE KEY-----\nMIIE"));
        }

        #[test]
        fn detects_github_token() {
            assert!(contains_secret(
                "ghp_0123456789abcdefghijklmnopqrstuvwxyzABCD"
            ));
        }

        #[test]
        fn detects_bearer_assignment() {
            assert!(contains_secret("api_key=abcdef0123456789ABCDEF"));
        }

        #[test]
        fn allows_benign_text() {
            assert!(!contains_secret(
                "GET /search?q=weather HTTP/1.1\r\nHost: example.com"
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crlfcrlf_boundary() {
        assert_eq!(
            find_crlfcrlf(b"GET / HTTP/1.1\r\nHost: x\r\n\r\nbody"),
            Some(23)
        );
        assert_eq!(find_crlfcrlf(b"partial\r\nheaders\r\n"), None);
    }

    #[test]
    fn parses_host_and_length() {
        let head = b"POST /x HTTP/1.1\r\nHost: api.example.com\r\nContent-Length: 12\r\n\r\n";
        let r = ParsedRequest::parse(head).unwrap();
        assert_eq!(r.host.as_deref(), Some("api.example.com"));
        assert_eq!(r.content_length, Some(12));
    }

    fn test_ca_pems() -> (String, String) {
        let mut params = rcgen::CertificateParams::new(Vec::new()).unwrap();
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "Ellmgate Test Inspection CA");
        let key = rcgen::KeyPair::generate().unwrap();
        let cert = params.self_signed(&key).unwrap();
        (cert.pem(), key.serialize_pem())
    }

    #[test]
    fn mints_leaf_from_ca() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = MitmCa::from_pem(&cert_pem, &key_pem).expect("load CA");
        let cfg = ca.server_config_for("api.example.com").expect("mint leaf");
        assert_eq!(cfg.alpn_protocols, vec![b"http/1.1".to_vec()]);
    }

    #[test]
    fn leaf_cache_returns_same_config() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = MitmCa::from_pem(&cert_pem, &key_pem).expect("load CA");
        let a = ca.server_config_for("cache.example.com").unwrap();
        let b = ca.server_config_for("cache.example.com").unwrap();
        assert!(Arc::ptr_eq(&a, &b));
    }

    fn client_connector(ca_cert_pem: &str) -> TlsConnector {
        let mut roots = RootCertStore::empty();
        let mut rd = ca_cert_pem.as_bytes();
        for cert in rustls_pemfile::certs(&mut rd) {
            roots.add(cert.unwrap()).unwrap();
        }
        let cfg = ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        TlsConnector::from(Arc::new(cfg))
    }

    async fn dummy_upstream() -> TcpStream {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let connect = TcpStream::connect(addr);
        let (client, accepted) = tokio::join!(connect, listener.accept());
        drop(accepted);
        client.unwrap()
    }

    #[tokio::test]
    async fn denies_domain_fronted_inner_host() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = Arc::new(MitmCa::from_pem(&cert_pem, &key_pem).unwrap());
        let allow = Arc::new(Allowlist::from_args(&["allowed.example".to_string()]).unwrap());
        let upstream = dummy_upstream().await;

        let (client_io, proxy_io) = tokio::io::duplex(16 * 1024);

        let ca_task = ca.clone();
        let allow_task = allow.clone();
        let handle = tokio::spawn(async move {
            mitm(
                &ca_task,
                proxy_io,
                "allowed.example",
                upstream,
                &allow_task,
                false,
            )
            .await
        });

        let connector = client_connector(&cert_pem);
        let name = ServerName::try_from("allowed.example").unwrap();
        let mut tls = connector.connect(name, client_io).await.unwrap();
        tls.write_all(b"GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        tls.read_to_end(&mut buf).await.ok();

        assert!(String::from_utf8_lossy(&buf).contains("403"));
        assert_eq!(handle.await.unwrap().unwrap(), MitmOutcome::DeniedHost);
    }

    #[tokio::test]
    async fn denies_request_without_host_header() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = Arc::new(MitmCa::from_pem(&cert_pem, &key_pem).unwrap());
        let allow = Arc::new(Allowlist::from_args(&["allowed.example".to_string()]).unwrap());
        let upstream = dummy_upstream().await;

        let (client_io, proxy_io) = tokio::io::duplex(16 * 1024);
        let ca_task = ca.clone();
        let allow_task = allow.clone();
        let handle = tokio::spawn(async move {
            mitm(
                &ca_task,
                proxy_io,
                "allowed.example",
                upstream,
                &allow_task,
                false,
            )
            .await
        });

        let connector = client_connector(&cert_pem);
        let name = ServerName::try_from("allowed.example").unwrap();
        let mut tls = connector.connect(name, client_io).await.unwrap();
        tls.write_all(b"GET / HTTP/1.1\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        tls.read_to_end(&mut buf).await.ok();

        assert!(String::from_utf8_lossy(&buf).contains("403"));
        assert_eq!(handle.await.unwrap().unwrap(), MitmOutcome::DeniedHost);
    }

    #[tokio::test]
    async fn blocks_outbound_secret_in_body() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = Arc::new(MitmCa::from_pem(&cert_pem, &key_pem).unwrap());
        let allow = Arc::new(Allowlist::from_args(&["allowed.example".to_string()]).unwrap());
        let upstream = dummy_upstream().await;

        let (client_io, proxy_io) = tokio::io::duplex(16 * 1024);

        let ca_task = ca.clone();
        let allow_task = allow.clone();
        let handle = tokio::spawn(async move {
            mitm(
                &ca_task,
                proxy_io,
                "allowed.example",
                upstream,
                &allow_task,
                true,
            )
            .await
        });

        let connector = client_connector(&cert_pem);
        let name = ServerName::try_from("allowed.example").unwrap();
        let mut tls = connector.connect(name, client_io).await.unwrap();
        let secret = "AKIAIOSFODNN7EXAMPLE";
        let req = format!(
            "POST /upload HTTP/1.1\r\nHost: allowed.example\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            secret.len(),
            secret
        );
        tls.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        tls.read_to_end(&mut buf).await.ok();

        assert!(String::from_utf8_lossy(&buf).contains("403"));
        assert_eq!(handle.await.unwrap().unwrap(), MitmOutcome::DeniedSecret);
    }

    #[tokio::test]
    async fn allows_permitted_host_without_secret_reaches_upstream_stage() {
        let (cert_pem, key_pem) = test_ca_pems();
        let ca = Arc::new(MitmCa::from_pem(&cert_pem, &key_pem).unwrap());
        let allow = Arc::new(Allowlist::from_args(&["allowed.example".to_string()]).unwrap());
        let upstream = dummy_upstream().await;

        let (client_io, proxy_io) = tokio::io::duplex(16 * 1024);

        let ca_task = ca.clone();
        let allow_task = allow.clone();
        let handle = tokio::spawn(async move {
            mitm(
                &ca_task,
                proxy_io,
                "allowed.example",
                upstream,
                &allow_task,
                true,
            )
            .await
        });

        let connector = client_connector(&cert_pem);
        let name = ServerName::try_from("allowed.example").unwrap();
        let mut tls = connector.connect(name, client_io).await.unwrap();
        tls.write_all(b"GET /ok HTTP/1.1\r\nHost: allowed.example\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut buf = Vec::new();
        tls.read_to_end(&mut buf).await.ok();

        let outcome = handle.await.unwrap();
        assert!(matches!(outcome, Ok(MitmOutcome::Forwarded) | Err(_)));
        let body = String::from_utf8_lossy(&buf);
        assert!(!body.contains("403"));
    }
}
