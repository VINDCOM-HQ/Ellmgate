use rustls::client::danger::ServerCertVerified;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, Error};
use std::mem::size_of;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::Security::Cryptography::*;

use crate::network_trust::TrustSet;

pub(super) struct WindowsTrust {
    anchors: Vec<Vec<u8>>,
}

struct Store(HCERTSTORE);
struct Leaf(*mut CERT_CONTEXT);
struct Chain(*mut CERT_CHAIN_CONTEXT);

impl Drop for Store {
    fn drop(&mut self) {
        unsafe { CertCloseStore(self.0, 0) };
    }
}

impl Drop for Leaf {
    fn drop(&mut self) {
        unsafe { CertFreeCertificateContext(self.0) };
    }
}

impl Drop for Chain {
    fn drop(&mut self) {
        unsafe { CertFreeCertificateChain(self.0) };
    }
}

fn system_error() -> Error {
    Error::General(format!(
        "Windows certificate verification failed: {}",
        std::io::Error::last_os_error()
    ))
}

fn encoded_length(data: &[u8]) -> Result<u32, Error> {
    u32::try_from(data.len()).map_err(|_| CertificateError::BadEncoding.into())
}

impl WindowsTrust {
    pub(super) fn new(set: &TrustSet) -> Result<Self, Error> {
        Ok(Self {
            anchors: set
                .authorities
                .iter()
                .map(|authority| authority.der.clone())
                .collect(),
        })
    }

    pub(super) fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        super::validate_leaf(end_entity, server_name, now)?;
        let leaf = unsafe {
            CertCreateCertificateContext(
                X509_ASN_ENCODING,
                end_entity.as_ptr(),
                encoded_length(end_entity)?,
            )
        };
        if leaf.is_null() {
            return Err(system_error());
        }
        let leaf = Leaf(leaf);
        if !ocsp_response.is_empty() {
            let blob = CRYPT_INTEGER_BLOB {
                cbData: encoded_length(ocsp_response)?,
                pbData: ocsp_response.as_ptr().cast_mut(),
            };
            if unsafe {
                CertSetCertificateContextProperty(
                    leaf.0,
                    CERT_OCSP_RESPONSE_PROP_ID,
                    0,
                    (&raw const blob).cast(),
                )
            } == 0
            {
                return Err(system_error());
            }
        }
        let store = unsafe {
            CertOpenStore(
                CERT_STORE_PROV_MEMORY,
                0,
                0,
                CERT_STORE_CREATE_NEW_FLAG,
                null(),
            )
        };
        if store.is_null() {
            return Err(system_error());
        }
        let store = Store(store);
        for cert in intermediates
            .iter()
            .map(|cert| cert.as_ref())
            .chain(self.anchors.iter().map(Vec::as_slice))
        {
            if unsafe {
                CertAddEncodedCertificateToStore(
                    store.0,
                    X509_ASN_ENCODING,
                    cert.as_ptr(),
                    encoded_length(cert)?,
                    CERT_STORE_ADD_USE_EXISTING,
                    null_mut(),
                )
            } == 0
            {
                return Err(system_error());
            }
        }
        let ticks = now
            .as_secs()
            .checked_add(11_644_473_600)
            .and_then(|time| time.checked_mul(10_000_000))
            .ok_or(Error::FailedToGetCurrentTime)?;
        let timestamp = FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        let mut oid = szOID_PKIX_KP_SERVER_AUTH.cast_mut();
        let mut parameters = CERT_CHAIN_PARA {
            cbSize: size_of::<CERT_CHAIN_PARA>() as u32,
            ..Default::default()
        };
        parameters.RequestedUsage.Usage.cUsageIdentifier = 1;
        parameters.RequestedUsage.Usage.rgpszUsageIdentifier = &raw mut oid;
        let flags = CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL
            | CERT_CHAIN_DISABLE_AIA
            | CERT_CHAIN_DISABLE_AUTH_ROOT_AUTO_UPDATE
            | CERT_CHAIN_DISABLE_MY_PEER_TRUST
            | CERT_CHAIN_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT
            | CERT_CHAIN_REVOCATION_CHECK_CACHE_ONLY;
        let mut chain = null_mut();
        if unsafe {
            CertGetCertificateChain(
                null_mut(),
                leaf.0,
                &timestamp,
                store.0,
                &parameters,
                flags,
                null(),
                &mut chain,
            )
        } == 0
        {
            return Err(system_error());
        }
        if chain.is_null() {
            return Err(Error::General(
                "Windows returned an empty certificate chain".into(),
            ));
        }
        let chain = Chain(chain);
        let errors = unsafe { (*chain.0).TrustStatus.dwErrorStatus };
        let policy_flags = policy_flags(errors, || self.managed_root(&chain)).ok_or_else(|| {
            Error::General(format!(
                "Windows certificate chain rejected (0x{errors:08x})"
            ))
        })?;
        let mut hostname: Vec<u16> = server_name
            .to_str()
            .trim_end_matches('.')
            .encode_utf16()
            .chain([0])
            .collect();
        let mut ssl = HTTPSPolicyCallbackData {
            Anonymous: HTTPSPolicyCallbackData_0 {
                cbSize: size_of::<HTTPSPolicyCallbackData>() as u32,
            },
            dwAuthType: AUTHTYPE_SERVER,
            fdwChecks: 0,
            pwszServerName: hostname.as_mut_ptr(),
        };
        let policy = CERT_CHAIN_POLICY_PARA {
            cbSize: size_of::<CERT_CHAIN_POLICY_PARA>() as u32,
            dwFlags: policy_flags,
            pvExtraPolicyPara: (&raw mut ssl).cast(),
        };
        let mut status = CERT_CHAIN_POLICY_STATUS {
            cbSize: size_of::<CERT_CHAIN_POLICY_STATUS>() as u32,
            ..Default::default()
        };
        if unsafe {
            CertVerifyCertificateChainPolicy(CERT_CHAIN_POLICY_SSL, chain.0, &policy, &mut status)
        } == 0
        {
            return Err(system_error());
        }
        if status.dwError != 0 {
            return Err(Error::General(format!(
                "Windows TLS policy rejected certificate (0x{:08x})",
                status.dwError
            )));
        }
        Ok(ServerCertVerified::assertion())
    }

    fn managed_root(&self, chain: &Chain) -> bool {
        unsafe {
            let context = &*chain.0;
            if context.cChain != 1 || context.rgpChain.is_null() {
                return false;
            }
            let Some(simple) = (*context.rgpChain).as_ref() else {
                return false;
            };
            if simple.cElement < 2 || simple.rgpElement.is_null() {
                return false;
            }
            let Some(last) = (*simple.rgpElement.add(simple.cElement as usize - 1)).as_ref() else {
                return false;
            };
            let Some(cert) = last.pCertContext.as_ref() else {
                return false;
            };
            let len = cert.cbCertEncoded as usize;
            if cert.pbCertEncoded.is_null() || len == 0 || len > isize::MAX as usize {
                return false;
            }
            let der = std::slice::from_raw_parts(cert.pbCertEncoded, len);
            self.anchors.iter().any(|authority| authority == der)
        }
    }
}

fn policy_flags(errors: u32, managed_root: impl FnOnce() -> bool) -> Option<u32> {
    let unavailable = CERT_TRUST_REVOCATION_STATUS_UNKNOWN | CERT_TRUST_IS_OFFLINE_REVOCATION;
    let flags = CERT_CHAIN_POLICY_IGNORE_END_REV_UNKNOWN_FLAG
        | CERT_CHAIN_POLICY_IGNORE_CA_REV_UNKNOWN_FLAG;
    match errors & !unavailable {
        0 => Some(flags),
        CERT_TRUST_IS_UNTRUSTED_ROOT if managed_root() => {
            Some(flags | CERT_CHAIN_POLICY_ALLOW_UNKNOWN_CA_FLAG)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_revocation_evidence_preserves_other_decisions() {
        for unavailable in [
            0,
            CERT_TRUST_IS_OFFLINE_REVOCATION,
            CERT_TRUST_REVOCATION_STATUS_UNKNOWN,
            CERT_TRUST_IS_OFFLINE_REVOCATION | CERT_TRUST_REVOCATION_STATUS_UNKNOWN,
        ] {
            let expected = CERT_CHAIN_POLICY_IGNORE_END_REV_UNKNOWN_FLAG
                | CERT_CHAIN_POLICY_IGNORE_CA_REV_UNKNOWN_FLAG;
            assert_eq!(policy_flags(unavailable, || false), Some(expected));
            let untrusted = unavailable | CERT_TRUST_IS_UNTRUSTED_ROOT;
            assert_eq!(policy_flags(untrusted, || false), None);
            assert_eq!(
                policy_flags(untrusted, || true),
                Some(expected | CERT_CHAIN_POLICY_ALLOW_UNKNOWN_CA_FLAG)
            );
            for bit in 0..32 {
                let flag = 1u32 << bit;
                if matches!(
                    flag,
                    CERT_TRUST_IS_OFFLINE_REVOCATION
                        | CERT_TRUST_REVOCATION_STATUS_UNKNOWN
                        | CERT_TRUST_IS_UNTRUSTED_ROOT
                ) {
                    continue;
                }
                assert_eq!(policy_flags(unavailable | flag, || true), None);
                assert_eq!(policy_flags(untrusted | flag, || true), None);
            }
        }
    }
}
