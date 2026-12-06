use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair, KeyUsagePurpose};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

pub(crate) const UPSTREAM_HOST: &str = "upstream.test";

pub(crate) struct TestCa {
    pub(crate) pem: String,
    issuer: Issuer<'static, KeyPair>,
}

impl TestCa {
    pub(crate) fn new(name: &str) -> Self {
        let key = KeyPair::generate().expect("ca key");
        let mut params = CertificateParams::new(Vec::<String>::new()).expect("ca params");
        params.distinguished_name.push(DnType::CommonName, name);
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        let certificate = params.self_signed(&key).expect("ca certificate");
        Self {
            pem: certificate.pem(),
            issuer: Issuer::new(params, key),
        }
    }

    fn leaf(&self, host: &str) -> (CertificateDer<'static>, PrivateKeyDer<'static>) {
        let key = KeyPair::generate().expect("leaf key");
        let mut params = CertificateParams::new(vec![host.to_string()]).expect("leaf params");
        params.distinguished_name.push(DnType::CommonName, host);
        let certificate = params.signed_by(&key, &self.issuer).expect("leaf");
        (
            certificate.der().clone(),
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der())),
        )
    }
}

pub(crate) struct ScratchFile {
    pub(crate) path: PathBuf,
}

impl ScratchFile {
    pub(crate) fn with_contents(name: &str, contents: &[u8]) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-outbound-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("scratch dir");
        let path = dir.join(name);
        std::fs::write(&path, contents).expect("scratch file");
        Self { path }
    }

    pub(crate) fn path_str(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }
}

impl Drop for ScratchFile {
    fn drop(&mut self) {
        if let Some(dir) = self.path.parent()
            && dir
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("ellmgate-outbound-"))
        {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

async fn read_head<S: AsyncRead + Unpin>(stream: &mut S) -> Option<String> {
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 64 * 1024 || stream.read(&mut byte).await.ok()? == 0 {
            return None;
        }
        head.push(byte[0]);
    }
    Some(String::from_utf8_lossy(&head).into_owned())
}

fn header(head: &str, name: &str) -> Option<String> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_string())
    })
}

async fn respond<S: AsyncWrite + Unpin>(stream: &mut S, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/plain\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

pub(crate) struct TlsUpstream {
    pub(crate) port: u16,
    pub(crate) requests: Arc<Mutex<Vec<String>>>,
    task: JoinHandle<()>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Behaviour {
    Answer,
    NeverAnswer,
    HeadersThenStall,
    Drip,
}

async fn behave<S: AsyncRead + AsyncWrite + Unpin>(tls: &mut S, behaviour: Behaviour) {
    match behaviour {
        Behaviour::Answer => respond(tls, "200 OK", "ok").await,
        Behaviour::NeverAnswer => std::future::pending::<()>().await,
        Behaviour::HeadersThenStall | Behaviour::Drip => {
            let head = "HTTP/1.1 200 OK\r\ncontent-type: image/png\r\ncontent-length: 64\r\n\r\nx";
            if tls.write_all(head.as_bytes()).await.is_err() || tls.flush().await.is_err() {
                return;
            }
            if behaviour == Behaviour::HeadersThenStall {
                std::future::pending::<()>().await;
            }
            for _ in 0..63 {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                if tls.write_all(b"x").await.is_err() || tls.flush().await.is_err() {
                    return;
                }
            }
        }
    }
}

impl TlsUpstream {
    pub(crate) async fn start(ca: &TestCa, host: &str) -> Self {
        Self::start_with(ca, host, Behaviour::Answer).await
    }

    pub(crate) async fn start_with(ca: &TestCa, host: &str, behaviour: Behaviour) -> Self {
        let (certificate, key) = ca.leaf(host);
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("tls versions")
            .with_no_client_auth()
            .with_single_cert(vec![certificate], key)
            .expect("server certificate");
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&requests);
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                let seen = Arc::clone(&seen);
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(stream).await else {
                        return;
                    };
                    let Some(head) = read_head(&mut tls).await else {
                        return;
                    };
                    let line = head.lines().next().unwrap_or_default().to_string();
                    seen.lock().expect("requests").push(line);
                    behave(&mut tls, behaviour).await;
                });
            }
        });
        Self {
            port,
            requests,
            task,
        }
    }

    pub(crate) fn url(&self, path: &str) -> String {
        format!("https://{UPSTREAM_HOST}:{}{path}", self.port)
    }

    pub(crate) fn address(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], self.port))
    }

    pub(crate) fn request_lines(&self) -> Vec<String> {
        self.requests.lock().expect("requests").clone()
    }
}

impl Drop for TlsUpstream {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProxiedRequest {
    pub(crate) method: String,
    pub(crate) target: String,
    pub(crate) authorization: Option<String>,
    pub(crate) host: Option<String>,
}

pub(crate) struct TestProxy {
    pub(crate) port: u16,
    seen: Arc<Mutex<Vec<ProxiedRequest>>>,
    task: JoinHandle<()>,
}

impl TestProxy {
    pub(crate) async fn start(routes: HashMap<String, SocketAddr>) -> Self {
        Self::start_with_auth(routes, None).await
    }

    pub(crate) async fn start_with_auth(
        routes: HashMap<String, SocketAddr>,
        required_authorization: Option<String>,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let recorder = Arc::clone(&seen);
        let routes = Arc::new(routes);
        let required = Arc::new(required_authorization);
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let recorder = Arc::clone(&recorder);
                let routes = Arc::clone(&routes);
                let required = Arc::clone(&required);
                tokio::spawn(async move {
                    serve_proxy_connection(stream, &routes, required.as_deref(), &recorder).await;
                });
            }
        });
        Self { port, seen, task }
    }

    pub(crate) fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub(crate) fn url_with_credentials(&self, username: &str, password: &str) -> String {
        format!("http://{username}:{password}@127.0.0.1:{}", self.port)
    }

    pub(crate) fn requests(&self) -> Vec<ProxiedRequest> {
        self.seen.lock().expect("proxy requests").clone()
    }
}

impl Drop for TestProxy {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve_proxy_connection(
    mut stream: TcpStream,
    routes: &HashMap<String, SocketAddr>,
    required_authorization: Option<&str>,
    recorder: &Mutex<Vec<ProxiedRequest>>,
) {
    let Some(head) = read_head(&mut stream).await else {
        return;
    };
    let mut parts = head.lines().next().unwrap_or_default().split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let target = parts.next().unwrap_or_default().to_string();
    let authorization = header(&head, "proxy-authorization");
    recorder
        .lock()
        .expect("proxy requests")
        .push(ProxiedRequest {
            method: method.clone(),
            target: target.clone(),
            authorization: authorization.clone(),
            host: header(&head, "host"),
        });
    if required_authorization.is_some_and(|required| authorization.as_deref() != Some(required)) {
        respond(&mut stream, "407 Proxy Authentication Required", "auth").await;
        return;
    }
    if method != "CONNECT" {
        respond(&mut stream, "200 OK", "forwarded").await;
        return;
    }
    let Some(address) = routes.get(&target) else {
        respond(&mut stream, "502 Bad Gateway", "unknown").await;
        return;
    };
    let Ok(mut upstream) = TcpStream::connect(address).await else {
        respond(&mut stream, "502 Bad Gateway", "down").await;
        return;
    };
    if stream
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .is_err()
    {
        return;
    }
    let _ = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await;
}

pub(crate) fn upstream_route(upstream: &TlsUpstream) -> HashMap<String, SocketAddr> {
    HashMap::from([(
        format!("{UPSTREAM_HOST}:{}", upstream.port),
        upstream.address(),
    )])
}
