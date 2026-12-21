use std::sync::{Arc, Mutex};

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
use rustls::RootCertStore;
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use rustls::{CertificateError, client::verify_server_name, server::ParsedCertificate};
use rustls::{DigitallySignedStruct, Error, SignatureScheme};

use super::TrustSet;

#[cfg(target_os = "macos")]
mod apple;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
type PlatformVerifier = linux::LinuxTrust;
#[cfg(target_os = "macos")]
type PlatformVerifier = apple::AppleTrust;
#[cfg(target_os = "windows")]
type PlatformVerifier = windows::WindowsTrust;
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
type PlatformVerifier = WebPkiServerVerifier;

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn validate_leaf(
    leaf: &CertificateDer<'_>,
    server_name: &ServerName<'_>,
    now: UnixTime,
) -> Result<(), Error> {
    verify_server_name(&ParsedCertificate::try_from(leaf)?, server_name)?;
    let (remaining, certificate) =
        x509_parser::parse_x509_certificate(leaf).map_err(|_| CertificateError::BadEncoding)?;
    if !remaining.is_empty() {
        return Err(CertificateError::BadEncoding.into());
    }
    let now = i64::try_from(now.as_secs()).map_err(|_| Error::FailedToGetCurrentTime)?;
    let validity = certificate.validity();
    if now < validity.not_before.timestamp() {
        return Err(CertificateError::NotValidYet.into());
    }
    if now > validity.not_after.timestamp() {
        return Err(CertificateError::Expired.into());
    }
    Ok(())
}

pub type TrustSource = Arc<dyn Fn() -> Arc<TrustSet> + Send + Sync>;

struct ManagedTrustVerifier {
    source: TrustSource,
    provider: Arc<CryptoProvider>,
    cache: Mutex<Option<VerifierCache>>,
}

struct VerifierCache {
    generation: u64,
    verifier: Arc<PlatformVerifier>,
    #[cfg(target_os = "linux")]
    loaded_at: std::time::Instant,
}

impl VerifierCache {
    fn is_current(&self, generation: u64) -> bool {
        if self.generation != generation {
            return false;
        }
        #[cfg(target_os = "linux")]
        {
            self.loaded_at.elapsed() < std::time::Duration::from_secs(60)
        }
        #[cfg(not(target_os = "linux"))]
        true
    }
}

impl std::fmt::Debug for ManagedTrustVerifier {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("ManagedTrustVerifier")
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn roots(set: &TrustSet) -> RootCertStore {
    let mut store = RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    for authority in &set.authorities {
        if store
            .add(CertificateDer::from(authority.der.clone()))
            .is_err()
        {
            tracing::warn!(
                event = "network_trust",
                "a managed certificate authority could not be added to the trust store"
            );
        }
    }
    store
}

impl ManagedTrustVerifier {
    fn verifier(&self) -> Result<Arc<PlatformVerifier>, Error> {
        let set = (self.source)();
        let mut cache = self
            .cache
            .lock()
            .map_err(|_| Error::General(String::from("trust store unavailable")))?;
        if let Some(cached) = cache.as_ref()
            && cached.is_current(set.generation)
        {
            return Ok(cached.verifier.clone());
        }
        #[cfg(target_os = "macos")]
        let verifier = Arc::new(apple::AppleTrust::new(&set)?);
        #[cfg(target_os = "linux")]
        let verifier = Arc::new(linux::LinuxTrust::new(&set, self.provider.clone())?);
        #[cfg(target_os = "windows")]
        let verifier = Arc::new(windows::WindowsTrust::new(&set)?);
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        let verifier = WebPkiServerVerifier::builder_with_provider(
            Arc::new(roots(&set)),
            self.provider.clone(),
        )
        .build()
        .map_err(|error| Error::General(error.to_string()))?;
        *cache = Some(VerifierCache {
            generation: set.generation,
            verifier: verifier.clone(),
            #[cfg(target_os = "linux")]
            loaded_at: std::time::Instant::now(),
        });
        Ok(verifier)
    }
}

impl ServerCertVerifier for ManagedTrustVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        self.verifier()?.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        )
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub fn tls_config_with(source: TrustSource) -> Result<rustls::ClientConfig, Error> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = Arc::new(ManagedTrustVerifier {
        source,
        provider: provider.clone(),
        cache: Mutex::new(None),
    });
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    let config = {
        let mut config = config;
        config.resumption = rustls::client::Resumption::disabled();
        config
    };
    Ok(config)
}
