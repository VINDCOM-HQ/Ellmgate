use std::sync::Arc;

use core_foundation::base::{OSStatus, TCFType};
use core_foundation::date::CFDate;
use core_foundation::error::{CFError, kCFErrorDomainOSStatus};
use core_foundation::string::CFString;
use rustls::client::danger::ServerCertVerified;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, Error, OtherError};
use security_framework::certificate::SecCertificate;
use security_framework::policy::SecPolicy;
use security_framework::secure_transport::SslProtocolSide;
use security_framework::trust::SecTrust;
use security_framework::trust_settings::{Domain, TrustSettings};
use security_framework_sys::base::{
    errSecCertificateRevoked as CERTIFICATE_REVOKED,
    errSecCreateChainFailed as CREATE_CHAIN_FAILED, errSecHostNameMismatch as HOST_NAME_MISMATCH,
    errSecInvalidExtendedKeyUsage as INVALID_EXTENDED_KEY_USAGE,
    errSecItemNotFound as ITEM_NOT_FOUND, errSecNoTrustSettings as NO_TRUST_SETTINGS,
    errSecNotTrusted as NOT_TRUSTED,
};
use security_framework_sys::trust::{
    SecTrustRef, SecTrustResultType, kSecTrustResultInvalid, kSecTrustResultRecoverableTrustFailure,
};

use super::validate_leaf;
use crate::network_trust::TrustSet;

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecTrustGetTrustResult(trust: SecTrustRef, result: *mut SecTrustResultType) -> OSStatus;
}

pub(super) struct AppleTrust {
    anchors: Vec<SecCertificate>,
}

impl AppleTrust {
    pub(super) fn new(set: &TrustSet) -> Result<Self, Error> {
        let anchors = set
            .authorities
            .iter()
            .map(|authority| certificate(&authority.der))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self { anchors })
    }

    pub(super) fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        validate_leaf(end_entity, server_name, now)?;
        let peers = std::iter::once(end_entity)
            .chain(intermediates)
            .map(|cert| certificate(cert.as_ref()))
            .collect::<Result<Vec<_>, _>>()?;
        let name = server_name.to_str();
        let evaluate = |chain: &[SecCertificate]| {
            trust_for(chain, name.trim_end_matches('.'), ocsp_response, now)
        };
        let native = evaluate(&peers)?;
        let native_error = match native.evaluate_with_error() {
            Ok(()) => return Ok(ServerCertVerified::assertion()),
            Err(error) => error,
        };
        if self.anchors.is_empty() || !unknown_authority(&native, &native_error) {
            return Err(certificate_error(native_error));
        }

        let mut supplemental = evaluate(&peers)?;
        supplemental
            .set_anchor_certificates(&self.anchors)
            .map_err(configuration_error)?;
        supplemental
            .set_trust_anchor_certificates_only(true)
            .map_err(configuration_error)?;
        supplemental
            .evaluate_with_error()
            .map_err(certificate_error)?;
        let chain = supplemental.chain();
        if chain.len() < 2 || !chain.iter().all(no_explicit_trust_settings) {
            return Err(certificate_error(native_error));
        }

        let native = evaluate(&chain)?;
        match native.evaluate_with_error() {
            Ok(()) => Ok(ServerCertVerified::assertion()),
            Err(error)
                if unknown_authority(&native, &error)
                    && same_certificate_chain(&chain, &native.chain()) =>
            {
                Ok(ServerCertVerified::assertion())
            }
            Err(error) => Err(certificate_error(error)),
        }
    }
}

fn trust_for(
    chain: &[SecCertificate],
    name: &str,
    ocsp_response: &[u8],
    now: UnixTime,
) -> Result<SecTrust, Error> {
    const APPLE_EPOCH_FROM_UNIX: u64 = 978_307_200;
    let policy = SecPolicy::create_ssl(SslProtocolSide::SERVER, Some(name));
    let mut trust =
        SecTrust::create_with_certificates(chain, &[policy]).map_err(configuration_error)?;
    trust
        .set_network_fetch_allowed(false)
        .map_err(configuration_error)?;
    let seconds = now
        .as_secs()
        .checked_sub(APPLE_EPOCH_FROM_UNIX)
        .ok_or(Error::FailedToGetCurrentTime)?;
    trust
        .set_trust_verify_date(&CFDate::new(seconds as f64))
        .map_err(configuration_error)?;
    if !ocsp_response.is_empty() {
        trust
            .set_trust_ocsp_response(std::iter::once(ocsp_response))
            .map_err(configuration_error)?;
    }
    Ok(trust)
}

fn certificate(der: &[u8]) -> Result<SecCertificate, Error> {
    SecCertificate::from_der(der).map_err(|_| CertificateError::BadEncoding.into())
}

fn configuration_error(error: security_framework::base::Error) -> Error {
    Error::Other(OtherError(Arc::new(error)))
}

fn certificate_error(error: CFError) -> Error {
    const CERTIFICATE_EXPIRED: OSStatus = -67818;
    const CERTIFICATE_NOT_YET_VALID: OSStatus = -67819;
    match security_status(&error) {
        Some(HOST_NAME_MISMATCH) => CertificateError::NotValidForName.into(),
        Some(CERTIFICATE_EXPIRED) => CertificateError::Expired.into(),
        Some(CERTIFICATE_NOT_YET_VALID) => CertificateError::NotValidYet.into(),
        Some(CERTIFICATE_REVOKED) => CertificateError::Revoked.into(),
        Some(INVALID_EXTENDED_KEY_USAGE) => CertificateError::InvalidPurpose.into(),
        Some(CREATE_CHAIN_FAILED) => CertificateError::UnknownIssuer.into(),
        _ => CertificateError::Other(OtherError(Arc::new(std::io::Error::other(format!(
            "{error} ({})",
            error.code()
        )))))
        .into(),
    }
}

fn security_status(error: &CFError) -> Option<OSStatus> {
    let status_domain = unsafe { CFString::wrap_under_get_rule(kCFErrorDomainOSStatus) };
    if error.domain() != status_domain {
        return None;
    }
    OSStatus::try_from(error.code()).ok()
}

fn unknown_authority(trust: &SecTrust, error: &CFError) -> bool {
    if !matches!(
        security_status(error),
        Some(CREATE_CHAIN_FAILED | NOT_TRUSTED)
    ) {
        return false;
    }
    let mut result = kSecTrustResultInvalid;
    let status = unsafe { SecTrustGetTrustResult(trust.as_concrete_TypeRef(), &mut result) };
    status == 0 && result == kSecTrustResultRecoverableTrustFailure
}

fn no_explicit_trust_settings(certificate: &SecCertificate) -> bool {
    [Domain::User, Domain::Admin, Domain::System]
        .into_iter()
        .all(|domain| {
            TrustSettings::new(domain)
                .tls_trust_settings_for_certificate(certificate)
                .is_err_and(|error| matches!(error.code(), ITEM_NOT_FOUND | NO_TRUST_SETTINGS))
        })
}

fn same_certificate_chain(first: &[SecCertificate], second: &[SecCertificate]) -> bool {
    first.len() == second.len()
        && first
            .iter()
            .zip(second)
            .all(|(first, second)| first.to_der() == second.to_der())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn leaf(names: &[&str]) -> CertificateDer<'static> {
        let mut params = rcgen::CertificateParams::new(
            names
                .iter()
                .map(|name| name.to_string())
                .collect::<Vec<_>>(),
        )
        .expect("certificate parameters");
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "gateway.example.test");
        params.not_before = rcgen::date_time_ymd(2024, 1, 1);
        params.not_after = rcgen::date_time_ymd(2025, 1, 1);
        let key = rcgen::KeyPair::generate().expect("leaf key");
        params
            .self_signed(&key)
            .expect("leaf certificate")
            .der()
            .clone()
    }

    #[test]
    fn leaf_subject_alternative_names_are_necessary_for_dns_and_ip() {
        let now = UnixTime::since_unix_epoch(Duration::from_secs(1_717_200_000));
        let cert = leaf(&["gateway.example.test", "127.0.0.1"]);
        for name in ["gateway.example.test", "127.0.0.1"] {
            let name = ServerName::try_from(name).expect("server name");
            assert!(validate_leaf(&cert, &name, now).is_ok());
            assert!(validate_leaf(&leaf(&[]), &name, now).is_err());
        }
        for name in ["wrong.example.test", "127.0.0.2"] {
            let name = ServerName::try_from(name).expect("server name");
            assert!(matches!(
                validate_leaf(&cert, &name, now),
                Err(Error::InvalidCertificate(
                    CertificateError::NotValidForName
                        | CertificateError::NotValidForNameContext { .. }
                ))
            ));
        }
    }

    #[test]
    fn leaf_time_errors_are_refused_before_native_evaluation() {
        let cert = leaf(&["gateway.example.test"]);
        let name = ServerName::try_from("gateway.example.test").expect("server name");
        let too_early = UnixTime::since_unix_epoch(Duration::from_secs(1_700_000_000));
        let too_late = UnixTime::since_unix_epoch(Duration::from_secs(1_750_000_000));
        assert_eq!(
            validate_leaf(&cert, &name, too_early),
            Err(CertificateError::NotValidYet.into())
        );
        assert_eq!(
            validate_leaf(&cert, &name, too_late),
            Err(CertificateError::Expired.into())
        );
    }
}
