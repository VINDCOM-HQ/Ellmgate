use std::time::Instant;
use std::{fs, sync::Arc};

use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

#[tokio::test]
async fn configured_redis_tls_verifies_the_private_ca_and_hostname() {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let path = std::env::temp_dir().join(format!("ellmgate-redis-ca-{}.pem", uuid::Uuid::new_v4()));
    fs::write(&path, cert.cert.pem()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(
        vec![CertificateDer::from_pem_slice(cert.cert.pem().as_bytes()).unwrap()],
        PrivateKeyDer::from_pem_slice(cert.signing_key.serialize_pem().as_bytes()).unwrap(),
    )
    .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let service = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(mut stream) = acceptor.accept(stream).await else {
                    return;
                };
                let mut data = [0; 4096];
                while let Ok(count) = stream.read(&mut data).await {
                    if count == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&data[..count]);
                    let setup = text.matches("\r\nSETINFO\r\n").count();
                    let mut response = "+OK\r\n".repeat(setup);
                    if text.contains("\r\nPING\r\n") {
                        response.push_str("+PONG\r\n");
                    }
                    if stream.write_all(response.as_bytes()).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    let verified = client(&format!("rediss://localhost:{port}"), Some(&path)).unwrap();
    let wrong_name = client(&format!("rediss://127.0.0.1:{port}"), Some(&path)).unwrap();
    let unknown_ca = client(&format!("rediss://localhost:{port}"), None).unwrap();
    let plaintext = client(&format!("redis://localhost:{port}"), Some(&path));
    let insecure = client(&format!("rediss://localhost:{port}/#insecure"), Some(&path));
    fs::remove_file(path).unwrap();
    let mut connection = verified.get_multiplexed_async_connection().await.unwrap();
    let pong: String = redis::cmd("PING")
        .query_async(&mut connection)
        .await
        .unwrap();
    assert_eq!(pong, "PONG");
    assert!(wrong_name.get_multiplexed_async_connection().await.is_err());
    assert!(unknown_ca.get_multiplexed_async_connection().await.is_err());
    assert!(plaintext.is_err());
    assert!(insecure.is_err());
    service.abort();
}

#[derive(Clone, Copy)]
pub(crate) enum Answer {
    Stored,
    Exists,
    Silent,
}

async fn stand_in_redis(answers: Vec<Answer>) -> Result<String, std::io::Error> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let mut answers = answers.into_iter();
        let mut buffer = vec![0u8; 4096];
        while let Ok(read) = stream.read(&mut buffer).await {
            if read == 0 {
                break;
            }
            let text = String::from_utf8_lossy(&buffer[..read]).to_string();
            let setup = text.matches("SETINFO").count();
            let mut reply = "+OK\r\n".repeat(setup);
            if text.contains("\r\nNX\r\n") {
                match answers.next() {
                    Some(Answer::Stored) => reply.push_str("+OK\r\n"),
                    Some(Answer::Exists) => reply.push_str("$-1\r\n"),
                    Some(Answer::Silent) | None => {}
                }
            }
            if !reply.is_empty() && stream.write_all(reply.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    Ok(format!("redis://{address}"))
}

pub(crate) async fn manager(
    answers: Vec<Answer>,
) -> Result<ConnectionManager, Box<dyn std::error::Error>> {
    let url = stand_in_redis(answers).await?;
    Ok(connect(redis::Client::open(url)?).await?)
}

#[tokio::test]
async fn a_key_is_reserved_once_and_then_reported_as_replayed()
-> Result<(), Box<dyn std::error::Error>> {
    let redis = manager(vec![Answer::Stored, Answer::Exists]).await?;
    assert_eq!(
        reserve_once(&redis, "ibgw:test:k", 60).await,
        Reservation::Fresh
    );
    assert_eq!(
        reserve_once(&redis, "ibgw:test:k", 60).await,
        Reservation::Replayed
    );
    Ok(())
}

#[tokio::test]
async fn a_redis_that_stops_answering_is_unavailable_within_the_response_timeout()
-> Result<(), Box<dyn std::error::Error>> {
    let redis = manager(vec![Answer::Silent]).await?;
    let started = Instant::now();
    assert_eq!(
        reserve_once(&redis, "ibgw:test:slow", 60).await,
        Reservation::Unavailable
    );
    let waited = started.elapsed();
    assert!(waited >= RESPONSE_TIMEOUT, "{waited:?}");
    assert!(waited < RESPONSE_TIMEOUT * 4, "{waited:?}");
    Ok(())
}

#[test]
fn production_redis_refuses_plaintext_and_insecure_tls() {
    for url in [
        "redis://localhost:6379",
        "redis://redis:6379",
        "rediss://localhost:6380/#insecure",
    ] {
        assert!(client_with_policy(url, None, false).is_err());
    }
    assert!(client_with_policy("rediss://localhost:6380", None, false).is_ok());
    assert!(client_with_policy("redis://localhost:6379", None, true).is_ok());
}
