use std::sync::{Arc, Mutex};

use rustls::client::WebPkiServerVerifier;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error, RootCertStore, SignatureScheme};

use super::TrustSet;

pub type TrustSource = Arc<dyn Fn() -> Arc<TrustSet> + Send + Sync>;

struct ManagedTrustVerifier {
    source: TrustSource,
    provider: Arc<CryptoProvider>,
    cache: Mutex<Option<(u64, Arc<WebPkiServerVerifier>)>>,
}

impl std::fmt::Debug for ManagedTrustVerifier {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("ManagedTrustVerifier")
    }
}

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
    fn verifier(&self) -> Result<Arc<WebPkiServerVerifier>, Error> {
        let set = (self.source)();
        let mut cache = self
            .cache
            .lock()
            .map_err(|_| Error::General(String::from("trust store unavailable")))?;
        if let Some((generation, verifier)) = cache.as_ref()
            && *generation == set.generation
        {
            return Ok(verifier.clone());
        }
        let verifier = WebPkiServerVerifier::builder_with_provider(
            Arc::new(roots(&set)),
            self.provider.clone(),
        )
        .build()
        .map_err(|error| Error::General(error.to_string()))?;
        *cache = Some((set.generation, verifier.clone()));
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
    Ok(rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth())
}
