use ellmgate_engine_api::launch::development_transport_allowed;

#[test]
fn plaintext_requires_both_a_development_build_and_explicit_mode() {
    for mode in [
        None,
        Some("production"),
        Some("test"),
        Some(""),
        Some("Development"),
    ] {
        assert!(!development_transport_allowed(true, mode));
        assert!(!development_transport_allowed(false, mode));
    }
    assert!(development_transport_allowed(true, Some("development")));
    assert!(!development_transport_allowed(false, Some("development")));
}

#[cfg(feature = "transport-tls")]
#[test]
fn missing_and_partial_tls_configuration_fail_closed() {
    use ellmgate_engine_api::transport_tls::configured;
    assert!(configured(None, None, false).is_err());
    assert!(configured(None, None, true).expect("development").is_none());
    assert!(configured(Some("missing".into()), None, true).is_err());
    assert!(configured(None, Some("missing".into()), true).is_err());
    assert!(configured(Some("missing".into()), Some("missing".into()), true).is_err());
}

#[cfg(feature = "transport-tls")]
#[tokio::test]
async fn tls_listener_verifies_certificate_identity_and_refuses_plaintext() {
    use ellmgate_engine_api::transport_tls::{accept, configured};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-tls-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&directory).unwrap();
    let certificate = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let cert = directory.join("chain.pem");
    let key = directory.join("key.pem");
    std::fs::write(&cert, certificate.cert.pem()).unwrap();
    std::fs::write(&key, certificate.signing_key.serialize_pem()).unwrap();
    let tls = configured(
        Some(cert.into_os_string()),
        Some(key.into_os_string()),
        false,
    )
    .unwrap()
    .unwrap();
    std::fs::remove_dir_all(directory).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for _ in 0..4 {
            let (stream, _) = listener.accept().await.unwrap();
            if let Ok(mut stream) = accept(stream, Some(&tls)).await {
                let mut buffer = [0; 4];
                if stream.read_exact(&mut buffer).await.is_ok() {
                    stream.write_all(b"pong").await.unwrap();
                }
            }
        }
    });
    for (trusted, name, succeeds) in [
        (true, "localhost", true),
        (false, "localhost", false),
        (true, "wrong.example", false),
    ] {
        let mut roots = rustls::RootCertStore::empty();
        if trusted {
            roots.add(certificate.cert.der().clone()).unwrap();
        }
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        let stream = tokio::net::TcpStream::connect(address).await.unwrap();
        let connection = connector
            .connect(
                rustls::pki_types::ServerName::try_from(name).unwrap(),
                stream,
            )
            .await;
        assert_eq!(connection.is_ok(), succeeds);
        if let Ok(mut stream) = connection {
            stream.write_all(b"ping").await.unwrap();
            let mut reply = [0; 4];
            stream.read_exact(&mut reply).await.unwrap();
            assert_eq!(&reply, b"pong");
        }
    }
    let mut plain = tokio::net::TcpStream::connect(address).await.unwrap();
    plain
        .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .await
        .unwrap();
    let mut reply = [0; 4];
    assert!(plain.read_exact(&mut reply).await.is_err() || &reply != b"pong");
    server.await.unwrap();
}
