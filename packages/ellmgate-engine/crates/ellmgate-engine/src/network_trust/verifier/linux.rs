use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};
use std::sync::Arc;

use ellmgate_local_storage::machine_trust::{read_protected_file, read_protected_file_strict};
use rustls::client::danger::ServerCertVerified;
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, TrustAnchor, UnixTime};
use rustls::{CertificateError, Error, OtherError};
use sha2::{Digest, Sha256};
use webpki::{EndEntityCert, KeyUsage, VerifiedPath, anchor_from_trusted_cert, spki_for_anchor};
use x509_parser::parse_x509_certificate;

use crate::network_trust::TrustSet;

mod p11;
#[cfg(test)]
mod tests;

const DEBIAN_BUNDLE: &str = "/etc/ssl/certs/ca-certificates.crt";
const DEBIAN_SELECTION: &str = "/etc/ca-certificates.conf";
const DEBIAN_CERTIFICATES: &str = "/usr/share/ca-certificates";
const RPM_BUNDLE: &str = "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem";
const MAX_POLICY_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Default)]
struct Distrust {
    public_keys: HashSet<[u8; 32]>,
    issuer_serials: HashSet<([u8; 32], Vec<u8>)>,
    issuance_cutoffs: HashMap<[u8; 32], i64>,
    live_anchors: Option<HashSet<[u8; 32]>>,
}

impl Distrust {
    fn check(&self, der: &[u8]) -> Result<(), webpki::Error> {
        if self.public_keys.is_empty() && self.issuer_serials.is_empty() {
            return Ok(());
        }
        let certificate = parsed(der)?;
        let key: [u8; 32] = Sha256::digest(certificate.public_key().raw).into();
        let issuer_serial = issuer_serial(certificate.issuer().as_raw(), certificate.raw_serial());
        if self.public_keys.contains(&key) || self.issuer_serials.contains(&issuer_serial) {
            return Err(webpki::Error::CertDistrusted);
        }
        Ok(())
    }

    fn check_issuance(
        &self,
        issuer_key: &[u8],
        leaf_not_before: Option<i64>,
    ) -> Result<(), webpki::Error> {
        let Some(leaf_not_before) = leaf_not_before else {
            return Ok(());
        };
        let issuer_key: [u8; 32] = Sha256::digest(issuer_key).into();
        if let Some(cutoff) = self.issuance_cutoffs.get(&issuer_key)
            && leaf_not_before > *cutoff
        {
            return Err(webpki::Error::CertDistrusted);
        }
        Ok(())
    }

    fn has_native_anchor(&self, der: &[u8]) -> bool {
        self.live_anchors.as_ref().is_none_or(|allowed| {
            let certificate_id: [u8; 32] = Sha256::digest(der).into();
            allowed.contains(&certificate_id)
        })
    }
}

pub(super) struct LinuxTrust {
    native: Vec<TrustAnchor<'static>>,
    supplemental: Vec<TrustAnchor<'static>>,
    distrust: Distrust,
    provider: Arc<CryptoProvider>,
}

impl LinuxTrust {
    pub(super) fn new(set: &TrustSet, provider: Arc<CryptoProvider>) -> Result<Self, Error> {
        let rpm_bundle =
            read_protected_file(Path::new(RPM_BUNDLE), MAX_POLICY_BYTES).map_err(|error| {
                Error::General(format!(
                    "Could not read optional CA bundle {RPM_BUNDLE}: {error:#}"
                ))
            })?;
        let (system, distrust) = match rpm_bundle {
            Some(bundle) => {
                let system = certificates(&bundle)?;
                let distrust = p11::distrust(&system)?;
                (system, distrust)
            }
            None => {
                let selection = protected_bytes(Path::new(DEBIAN_SELECTION))?;
                let bundle = protected_bytes(Path::new(DEBIAN_BUNDLE))?;
                let distrust = debian_distrust(&selection, protected_bytes)?;
                (certificates(&bundle)?, distrust)
            }
        };
        let supplemental = set
            .authorities
            .iter()
            .map(|authority| CertificateDer::from(authority.der.clone()));
        Self::from_policy(system, supplemental, distrust, provider)
    }

    fn from_policy(
        system: impl IntoIterator<Item = CertificateDer<'static>>,
        supplemental: impl IntoIterator<Item = CertificateDer<'static>>,
        distrust: Distrust,
        provider: Arc<CryptoProvider>,
    ) -> Result<Self, Error> {
        let native = anchors(
            system
                .into_iter()
                .filter(|der| distrust.has_native_anchor(der)),
            &distrust,
        )?;
        if native.is_empty() {
            return Err(Error::General(String::from(
                "Linux system CA trust is empty",
            )));
        }
        let supplemental = anchors(supplemental, &distrust)?;
        Ok(Self {
            native,
            supplemental,
            distrust,
            provider,
        })
    }

    pub(super) fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        self.distrust.check(end_entity).map_err(certificate_error)?;
        let leaf = EndEntityCert::try_from(end_entity).map_err(certificate_error)?;
        leaf.verify_is_valid_for_subject_name(server_name)
            .map_err(certificate_error)?;
        let leaf_not_before = if self.distrust.issuance_cutoffs.is_empty() {
            None
        } else {
            Some(
                parsed(end_entity)
                    .map_err(certificate_error)?
                    .validity()
                    .not_before
                    .timestamp(),
            )
        };
        let check_path = |path: &VerifiedPath<'_>| {
            for cert in path.intermediate_certificates() {
                let der = cert.der();
                self.distrust.check(&der)?;
                if leaf_not_before.is_some() {
                    self.distrust
                        .check_issuance(&cert.subject_public_key_info(), leaf_not_before)?;
                }
            }
            if leaf_not_before.is_some() {
                self.distrust
                    .check_issuance(&spki_for_anchor(path.anchor()), leaf_not_before)?;
            }
            Ok(())
        };
        let verify = |anchors: &[TrustAnchor<'_>]| {
            leaf.verify_for_usage(
                self.provider.signature_verification_algorithms.all,
                anchors,
                intermediates,
                now,
                KeyUsage::server_auth(),
                None,
                Some(&check_path),
            )
            .map(|_| ())
        };
        let result = match verify(&self.native) {
            Err(webpki::Error::UnknownIssuer) if !self.supplemental.is_empty() => {
                verify(&self.supplemental)
            }
            result => result,
        };
        result.map_err(certificate_error)?;
        Ok(ServerCertVerified::assertion())
    }
}

fn anchors(
    certificates: impl IntoIterator<Item = CertificateDer<'static>>,
    distrust: &Distrust,
) -> Result<Vec<TrustAnchor<'static>>, Error> {
    certificates
        .into_iter()
        .filter_map(|certificate| match distrust.check(&certificate) {
            Err(webpki::Error::CertDistrusted) => None,
            result => Some(
                result
                    .and_then(|()| anchor_from_trusted_cert(&certificate))
                    .map(|anchor| anchor.to_owned())
                    .map_err(certificate_error),
            ),
        })
        .collect()
}

fn protected_bytes(path: &Path) -> Result<Vec<u8>, Error> {
    read_protected_file_strict(path, MAX_POLICY_BYTES)
        .map_err(|error| {
            Error::General(format!(
                "Could not read Linux system CA trust file {}: {error}",
                path.display()
            ))
        })?
        .ok_or_else(|| {
            Error::General(format!(
                "Linux system CA trust file {} is missing",
                path.display()
            ))
        })
}

fn certificates(pem: &[u8]) -> Result<Vec<CertificateDer<'static>>, Error> {
    CertificateDer::pem_slice_iter(pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| CertificateError::BadEncoding.into())
}

fn debian_distrust(
    selection: &[u8],
    read: impl Fn(&Path) -> Result<Vec<u8>, Error>,
) -> Result<Distrust, Error> {
    let selection = std::str::from_utf8(selection)
        .map_err(|_| Error::General(String::from("Linux CA selection file is not UTF-8")))?;
    let mut distrust = Distrust::default();
    for name in selection
        .lines()
        .filter_map(|line| line.trim().strip_prefix('!'))
    {
        let name = Path::new(name);
        if !name
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
            || name.extension().is_none_or(|extension| extension != "crt")
        {
            return Err(Error::General(String::from(
                "Linux CA selection contains an invalid path",
            )));
        }
        let denied = certificates(&read(&Path::new(DEBIAN_CERTIFICATES).join(name))?)?;
        if denied.is_empty() {
            return Err(Error::General(String::from(
                "A deselected Linux CA file contains no certificates",
            )));
        }
        for certificate in denied {
            distrust
                .public_keys
                .insert(public_key_id(&certificate).map_err(certificate_error)?);
        }
    }
    Ok(distrust)
}

fn public_key_id(der: &[u8]) -> Result<[u8; 32], webpki::Error> {
    Ok(Sha256::digest(parsed(der)?.public_key().raw).into())
}

fn parsed(der: &[u8]) -> Result<x509_parser::certificate::X509Certificate<'_>, webpki::Error> {
    let (remaining, certificate) =
        parse_x509_certificate(der).map_err(|_| webpki::Error::BadDer)?;
    if !remaining.is_empty() {
        return Err(webpki::Error::BadDer);
    }
    Ok(certificate)
}

fn issuer_serial(issuer: &[u8], serial: &[u8]) -> ([u8; 32], Vec<u8>) {
    let start = serial
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(serial.len());
    (Sha256::digest(issuer).into(), serial[start..].to_vec())
}

fn certificate_error(error: webpki::Error) -> Error {
    let mapped = match error {
        webpki::Error::UnknownIssuer => CertificateError::UnknownIssuer,
        webpki::Error::BadDer | webpki::Error::BadDerTime => CertificateError::BadEncoding,
        webpki::Error::CertNotValidForName(_) => CertificateError::NotValidForName,
        webpki::Error::CertExpired { time, not_after } => {
            CertificateError::ExpiredContext { time, not_after }
        }
        webpki::Error::CertNotValidYet { time, not_before } => {
            CertificateError::NotValidYetContext { time, not_before }
        }
        webpki::Error::CertDistrusted | webpki::Error::CertRevoked => CertificateError::Revoked,
        webpki::Error::RequiredEkuNotFoundContext(_) => CertificateError::InvalidPurpose,
        _ => CertificateError::Other(OtherError(Arc::new(error))),
    };
    mapped.into()
}
