use super::*;
use axum::Router;
use axum::extract::ConnectInfo;
use axum::routing::get;
use std::{fs, path::PathBuf};

struct Fixture {
    dir: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("gateway-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let pair = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        fs::write(dir.join("cert.pem"), pair.cert.pem()).unwrap();
        fs::write(dir.join("key.pem"), pair.signing_key.serialize_pem()).unwrap();
        Self { dir }
    }

    fn load(&self) -> Result<Option<TlsAcceptor>> {
        configured(
            Some(self.dir.join("cert.pem").into_os_string()),
            Some(self.dir.join("key.pem").into_os_string()),
        )
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn tls_configuration_fails_closed() {
    let fixture = Fixture::new();
    let cert = fixture.dir.join("cert.pem").into_os_string();
    assert!(configured(None, None).unwrap().is_none());
    assert!(configured(Some(cert.clone()), None).is_err());
    assert!(configured(None, Some(cert.clone())).is_err());
    assert!(fixture.load().unwrap().is_some());
    let other = Fixture::new();
    assert!(configured(Some(cert), Some(other.dir.join("key.pem").into_os_string())).is_err());
    fs::write(fixture.dir.join("cert.pem"), "invalid").unwrap();
    assert!(fixture.load().is_err());
}

#[tokio::test]
async fn verified_tls_requires_the_right_ca_and_name_and_refuses_plain_http() {
    let fixture = Fixture::new();
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = tcp.local_addr().unwrap();
    let tls = fixture.load().unwrap().unwrap();
    let router = Router::new().route(
        "/health",
        get(
            move |ConnectInfo(peer): ConnectInfo<SocketAddr>,
                  axum::Extension(_): axum::Extension<DirectTls>,
                  uri: axum::http::Uri,
                  headers: axum::http::HeaderMap| async move {
                assert!(peer.ip().is_loopback());
                let facts = crate::request_facts::RequestFacts::from_listener(
                    &uri,
                    &headers,
                    Some(peer),
                    &[],
                    true,
                );
                assert_eq!(
                    facts.htu,
                    format!("https://localhost:{}/health", address.port())
                );
                "ok"
            },
        ),
    );
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve(tcp, tls, router, async move {
        let _ = stopped.await;
    }));
    let _slow_handshake = TcpStream::connect(address).await.unwrap();
    tokio::task::spawn_blocking(move || {
        let target = address.to_string();
        let ca = fixture.dir.join("cert.pem");
        assert!(crate::health_probe::probe_tls(&target, "localhost", Some(&ca)).unwrap());
        assert!(crate::health_probe::probe_tls(&target, "wrong.example", Some(&ca)).is_err());
        assert!(crate::health_probe::probe_tls(&target, "localhost", None).is_err());
        assert!(!crate::health_probe::probe(&target).unwrap_or(false));
    })
    .await
    .unwrap();
    stop.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

#[test]
fn direct_tls_proof_url_ignores_forwarded_scheme() {
    let uri = "/v1/chat/completions?stream=true".parse().unwrap();
    let mut headers = axum::http::HeaderMap::new();
    headers.insert("host", "gateway.test".parse().unwrap());
    headers.insert("x-forwarded-host", "edge.test:8443".parse().unwrap());
    headers.insert("x-forwarded-proto", "http".parse().unwrap());
    let peer = "127.0.0.1:443".parse().unwrap();
    let trusted = ["127.0.0.0/8".parse().unwrap()];
    let facts = |nets: &[ipnet::IpNet], direct| {
        crate::request_facts::RequestFacts::from_listener(&uri, &headers, Some(peer), nets, direct)
            .htu
    };
    assert_eq!(facts(&[], true), "https://gateway.test/v1/chat/completions");
    assert_eq!(
        facts(&trusted, true),
        "https://edge.test:8443/v1/chat/completions"
    );
    assert_eq!(
        facts(&trusted, false),
        "http://edge.test:8443/v1/chat/completions"
    );
}

#[tokio::test]
async fn graceful_shutdown_finishes_an_existing_tls_event_stream() {
    use axum::response::sse::{Event, Sse};
    use futures::stream;
    use std::convert::Infallible;
    use tokio_util::sync::CancellationToken;

    let fixture = Fixture::new();
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let peer = tcp.local_addr().unwrap();
    let tls = fixture.load().unwrap().unwrap();
    let finish = CancellationToken::new();
    let release = finish.clone();
    let router = Router::new().route(
        "/events",
        get(move || async move {
            let first = stream::once(async { Ok::<_, Infallible>(Event::default().data("first")) });
            let last = stream::once(async move {
                release.cancelled().await;
                Ok(Event::default().data("last"))
            });
            Sse::new(first.chain(last))
        }),
    );
    let stop = CancellationToken::new();
    let server = tokio::spawn(serve(tcp, tls, router, stop.clone().cancelled_owned()));
    let ca = fs::read(fixture.dir.join("cert.pem")).unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .resolve("localhost", peer)
        .timeout(Duration::from_secs(5))
        .add_root_certificate(reqwest::Certificate::from_pem(&ca).unwrap())
        .build()
        .unwrap();
    let mut reply = client
        .get(format!("https://localhost:{}/events", peer.port()))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let first = reply.chunk().await.unwrap().unwrap();
    assert!(std::str::from_utf8(&first).unwrap().contains("data: first"));
    stop.cancel();
    finish.cancel();
    let tail = reply.text().await.unwrap();
    assert!(tail.contains("data: last"));
    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn health_probe_rejects_an_expired_certificate_from_its_trusted_ca() {
    let fixture = Fixture::new();
    let key = rcgen::KeyPair::generate().unwrap();
    let mut ca_params = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
    ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let issuer = rcgen::CertifiedIssuer::self_signed(ca_params, key).unwrap();
    let leaf_key = rcgen::KeyPair::generate().unwrap();
    let mut leaf = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    leaf.not_before = rcgen::date_time_ymd(2000, 1, 1);
    leaf.not_after = rcgen::date_time_ymd(2001, 1, 1);
    let expired = leaf.signed_by(&leaf_key, &issuer).unwrap();
    let ca_file = fixture.dir.join("ca.pem");
    fs::write(&ca_file, issuer.pem()).unwrap();
    fs::write(fixture.dir.join("cert.pem"), expired.pem()).unwrap();
    fs::write(fixture.dir.join("key.pem"), leaf_key.serialize_pem()).unwrap();
    let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target = tcp.local_addr().unwrap().to_string();
    let router = Router::new().route("/health", get(|| async { "ok" }));
    let server = tokio::spawn(serve(
        tcp,
        fixture.load().unwrap().unwrap(),
        router,
        std::future::pending(),
    ));
    let error = tokio::task::spawn_blocking(move || {
        crate::health_probe::probe_tls(&target, "localhost", Some(&ca_file))
    })
    .await
    .unwrap()
    .unwrap_err();
    let io = error.downcast_ref::<std::io::Error>().unwrap();
    assert!(matches!(
        io.get_ref()
            .and_then(|error| error.downcast_ref::<rustls::Error>()),
        Some(rustls::Error::InvalidCertificate(
            rustls::CertificateError::ExpiredContext { .. } | rustls::CertificateError::Expired
        ))
    ));
    server.abort();
}

#[test]
fn production_listener_requires_complete_tls_configuration() {
    assert!(listener_files(None, None, false, false).is_err());
    assert!(listener_files(None, None, false, true).is_ok());
    for development in [true, false] {
        assert!(listener_files(Some("cert.pem".into()), None, false, development).is_err());
        assert!(listener_files(None, None, true, development).is_err());
        assert!(
            listener_files(
                Some("cert.pem".into()),
                Some("key.pem".into()),
                true,
                development
            )
            .is_ok()
        );
    }
}
