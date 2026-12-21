use std::ffi::OsString;
use std::io;
use std::sync::Arc;

use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
pub use tokio_rustls::TlsAcceptor;

pub const CERT_FILE: &str = "ELLMGATE_ENGINE_TLS_CERT_FILE";
pub const KEY_FILE: &str = "ELLMGATE_ENGINE_TLS_KEY_FILE";

pub fn from_env() -> io::Result<Option<TlsAcceptor>> {
    configured(
        std::env::var_os(CERT_FILE),
        std::env::var_os(KEY_FILE),
        crate::launch::development_transport(),
    )
}

pub fn configured(
    cert: Option<OsString>,
    key: Option<OsString>,
    development: bool,
) -> io::Result<Option<TlsAcceptor>> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Engine TCP requires valid ELLMGATE_ENGINE_TLS_CERT_FILE and ELLMGATE_ENGINE_TLS_KEY_FILE; plaintext requires an explicit development build and ELLMGATE_ENV=development",
        )
    };
    let (cert, key) = match (cert, key) {
        (None, None) if development => return Ok(None),
        (Some(cert), Some(key)) => (cert, key),
        _ => return Err(invalid()),
    };
    let chain = CertificateDer::pem_file_iter(cert)
        .map_err(|_| invalid())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| invalid())?;
    let mut keys = PrivateKeyDer::pem_file_iter(key).map_err(|_| invalid())?;
    let key = keys.next().ok_or_else(invalid)?.map_err(|_| invalid())?;
    if chain.is_empty() || keys.next().is_some() {
        return Err(invalid());
    }
    let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
    .map_err(|_| invalid())?
    .with_no_client_auth()
    .with_single_cert(chain, key)
    .map_err(|_| invalid())?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Some(TlsAcceptor::from(Arc::new(config))))
}

pub trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Stream for T {}

pub async fn accept(
    stream: tokio::net::TcpStream,
    tls: Option<&TlsAcceptor>,
) -> io::Result<Box<dyn Stream>> {
    match tls {
        Some(tls) => {
            let stream =
                tokio::time::timeout(std::time::Duration::from_secs(5), tls.accept(stream))
                    .await
                    .map_err(|_| {
                        io::Error::new(io::ErrorKind::TimedOut, "TLS handshake deadline exceeded")
                    })??;
            Ok(Box::new(stream))
        }
        None => Ok(Box::new(stream)),
    }
}
