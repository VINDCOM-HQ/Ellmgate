use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair,
};
use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use super::*;

const REPLY: &[u8] = b"HTTP/1.1 201 Created\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"ok\":true}";

async fn read_head<S: AsyncRead + Unpin>(stream: &mut S) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).await.unwrap_or(0) != 1 {
            break;
        }
        head.push(byte[0]);
    }
    String::from_utf8_lossy(&head).to_string()
}

async fn answer<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S) -> String {
    let head = read_head(&mut stream).await;
    let _ = stream.write_all(REPLY).await;
    let _ = stream.shutdown().await;
    head
}

struct Seen {
    connect: String,
    request: String,
}

async fn fake_proxy(
    acceptor: Option<tokio_rustls::TlsAcceptor>,
) -> (SocketAddr, oneshot::Receiver<Seen>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    let (sender, receiver) = oneshot::channel();
    tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let connect = read_head(&mut stream).await;
        let _ = stream
            .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
            .await;
        let request = match acceptor {
            Some(acceptor) => match acceptor.accept(stream).await {
                Ok(tls) => answer(tls).await,
                Err(_) => String::new(),
            },
            None => answer(stream).await,
        };
        let _ = sender.send(Seen { connect, request });
    });
    (address, receiver)
}

fn proxy_at(address: SocketAddr, credentials: bool) -> crate::network_proxy::ManagedProxy {
    let mut document = json!({ "url": format!("http://{address}") });
    if credentials {
        document["credentials"] = json!({ "username": "svc", "password": "fake-proxy-password" });
    }
    crate::network_proxy::parse_managed(&document).expect("proxy")
}

fn trust_with(authority_pem: Option<&str>) -> Arc<rustls::ClientConfig> {
    let authorities = authority_pem
        .map(|pem| {
            crate::network_trust::usable_authorities(
                &[pem.to_string()],
                std::time::SystemTime::now(),
            )
        })
        .unwrap_or_default();
    let set = Arc::new(crate::network_trust::TrustSet::new(1, authorities));
    let source: crate::network_trust::TrustSource = Arc::new(move || set.clone());
    Arc::new(crate::network_trust::tls_config_with(source).expect("tls config"))
}

#[tokio::test]
async fn a_pinned_hop_connects_to_the_checked_address_and_keeps_the_hostname() {
    let (address, seen) = fake_proxy(None).await;
    let proxy = proxy_at(address, true);
    let url = reqwest::Url::parse("http://api.partner.example/v1/items?q=1").expect("url");
    let reply = send(
        &proxy,
        Hop {
            method: "POST",
            url: &url,
            headers: &[(String::from("x-api-key"), String::from("k"))],
            body: Some(b"{}"),
            addresses: &["203.0.113.7:80".parse().expect("address")],
            timeout: Duration::from_secs(5),
            max_body: 1024,
        },
        trust_with(None),
    )
    .await
    .expect("the tunnelled request succeeds");
    assert_eq!(reply.status, 201);
    assert_eq!(reply.body, b"{\"ok\":true}");
    assert!(
        reply
            .headers
            .iter()
            .any(|(name, value)| name == "content-type" && value == "application/json")
    );
    let seen = seen.await.expect("proxy saw the request");
    assert!(
        seen.connect
            .starts_with("CONNECT 203.0.113.7:80 HTTP/1.1\r\n"),
        "{}",
        seen.connect
    );
    assert!(
        seen.connect
            .contains("Proxy-Authorization: Basic c3ZjOmZha2UtcHJveHktcGFzc3dvcmQ="),
        "{}",
        seen.connect
    );
    assert!(
        seen.request.starts_with("POST /v1/items?q=1 HTTP/1.1\r\n"),
        "{}",
        seen.request
    );
    assert!(
        seen.request
            .to_ascii_lowercase()
            .contains("host: api.partner.example\r\n"),
        "{}",
        seen.request
    );
    assert!(seen.request.contains("x-api-key: k"), "{}", seen.request);
}

#[tokio::test]
async fn a_pinned_https_hop_verifies_the_hostname_not_the_address() {
    let authority_key = KeyPair::generate().expect("key");
    let mut authority_params = CertificateParams::new(Vec::<String>::new()).expect("params");
    authority_params.distinguished_name = DistinguishedName::new();
    authority_params
        .distinguished_name
        .push(DnType::CommonName, "Partner Test Root");
    authority_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let authority = authority_params
        .self_signed(&authority_key)
        .expect("authority");
    let issuer = Issuer::new(authority_params, authority_key);
    let server_key = KeyPair::generate().expect("key");
    let mut server_params =
        CertificateParams::new(vec![String::from("api.partner.example")]).expect("params");
    server_params.distinguished_name = DistinguishedName::new();
    server_params
        .distinguished_name
        .push(DnType::CommonName, "api.partner.example");
    server_params.is_ca = IsCa::ExplicitNoCa;
    server_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let server = server_params
        .signed_by(&server_key, &issuer)
        .expect("server certificate");
    let acceptor = {
        use rustls::pki_types::pem::PemObject;
        let chain = vec![
            rustls::pki_types::CertificateDer::from_pem_slice(server.pem().as_bytes())
                .expect("chain"),
        ];
        let key =
            rustls::pki_types::PrivateKeyDer::from_pem_slice(server_key.serialize_pem().as_bytes())
                .expect("key");
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("versions")
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .expect("server config");
        tokio_rustls::TlsAcceptor::from(Arc::new(config))
    };
    let (address, seen) = fake_proxy(Some(acceptor.clone())).await;
    let url = reqwest::Url::parse("https://api.partner.example/v1").expect("url");
    let targets: [SocketAddr; 1] = ["203.0.113.7:443".parse().expect("address")];
    let hop = || Hop {
        method: "GET",
        url: &url,
        headers: &[],
        body: None,
        addresses: &targets,
        timeout: Duration::from_secs(5),
        max_body: 1024,
    };
    let reply = send(
        &proxy_at(address, false),
        hop(),
        trust_with(Some(&authority.pem())),
    )
    .await
    .expect("the hostname certificate is accepted over a pinned address");
    assert_eq!(reply.status, 201);
    assert!(
        seen.await
            .expect("seen")
            .connect
            .starts_with("CONNECT 203.0.113.7:443 HTTP/1.1\r\n")
    );

    let (untrusted, _seen) = fake_proxy(Some(acceptor)).await;
    assert!(
        send(&proxy_at(untrusted, false), hop(), trust_with(None),)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_refused_connect_and_an_oversized_body_are_errors() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let _ = read_head(&mut stream).await;
            let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").await;
        }
    });
    let url = reqwest::Url::parse("http://api.partner.example/").expect("url");
    let refused = send(
        &proxy_at(address, false),
        Hop {
            method: "GET",
            url: &url,
            headers: &[],
            body: None,
            addresses: &["203.0.113.7:80".parse().expect("address")],
            timeout: Duration::from_secs(5),
            max_body: 1024,
        },
        trust_with(None),
    )
    .await;
    assert!(refused.is_err());

    let (address, _seen) = fake_proxy(None).await;
    let oversized = send(
        &proxy_at(address, false),
        Hop {
            method: "GET",
            url: &url,
            headers: &[],
            body: None,
            addresses: &["203.0.113.7:80".parse().expect("address")],
            timeout: Duration::from_secs(5),
            max_body: 4,
        },
        trust_with(None),
    )
    .await;
    assert!(oversized.is_err());
}

#[tokio::test]
async fn a_refused_address_moves_on_to_the_next_checked_address() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    let (sender, receiver) = oneshot::channel();
    tokio::spawn(async move {
        let mut connects = Vec::new();
        if let Ok((mut stream, _)) = listener.accept().await {
            connects.push(read_head(&mut stream).await);
            let _ = stream.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await;
        }
        if let Ok((mut stream, _)) = listener.accept().await {
            connects.push(read_head(&mut stream).await);
            let _ = stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await;
            let _ = answer(stream).await;
        }
        let _ = sender.send(connects);
    });
    let url = reqwest::Url::parse("http://api.partner.example/v1").expect("url");
    let targets: [SocketAddr; 2] = [
        "203.0.113.7:80".parse().expect("address"),
        "[2001:db8::7]:80".parse().expect("address"),
    ];
    let reply = send(
        &proxy_at(address, false),
        Hop {
            method: "GET",
            url: &url,
            headers: &[],
            body: None,
            addresses: &targets,
            timeout: Duration::from_secs(5),
            max_body: 1024,
        },
        trust_with(None),
    )
    .await
    .expect("the second checked address is used");
    assert_eq!(reply.status, 201);
    let connects = receiver.await.expect("connects");
    assert!(
        connects[0].starts_with("CONNECT 203.0.113.7:80 HTTP/1.1\r\n"),
        "{connects:?}"
    );
    assert!(
        connects[1].starts_with("CONNECT [2001:db8::7]:80 HTTP/1.1\r\n"),
        "{connects:?}"
    );
}

#[test]
fn an_ipv6_literal_host_is_a_valid_tls_name_without_its_brackets() {
    assert!(server_name("[2001:db8::7]").is_ok());
    assert!(server_name("2001:db8::7").is_ok());
    assert!(server_name("api.partner.example").is_ok());
    assert!(server_name("not a host").is_err());
}
