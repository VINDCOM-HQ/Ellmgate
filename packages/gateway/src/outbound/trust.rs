use std::path::Path;

use x509_parser::pem::Pem;

use super::OutboundError;

pub(super) const MAX_BUNDLE_BYTES: u64 = 4 * 1024 * 1024;
const CERTIFICATE_LABEL: &str = "CERTIFICATE";

#[derive(Clone, Default)]
pub(crate) struct ExtraRoots {
    certificates: Vec<reqwest::Certificate>,
    pems: Vec<Vec<u8>>,
    ders: Vec<Vec<u8>>,
    expired: usize,
}

impl std::fmt::Debug for ExtraRoots {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ExtraRoots")
            .field("certificates", &self.pems.len())
            .finish()
    }
}

impl ExtraRoots {
    pub(crate) fn load(path: &str) -> Result<Self, OutboundError> {
        let unreadable = || OutboundError::CaUnreadable {
            path: path.to_string(),
        };
        let metadata = std::fs::metadata(Path::new(path)).map_err(|_| unreadable())?;
        if !metadata.is_file() {
            return Err(unreadable());
        }
        if metadata.len() > MAX_BUNDLE_BYTES {
            return Err(OutboundError::CaTooLarge {
                path: path.to_string(),
            });
        }
        let bundle = std::fs::read(path).map_err(|_| unreadable())?;
        Self::parse(path, &bundle)
    }

    pub(super) fn parse(path: &str, bundle: &[u8]) -> Result<Self, OutboundError> {
        let mut roots = Self::default();
        for (index, block) in Pem::iter_from_buffer(bundle).enumerate() {
            let position = index + 1;
            let block = block.map_err(|_| OutboundError::CaNotPem {
                path: path.to_string(),
            })?;
            roots = roots.with_block(path, position, &block)?;
        }
        if roots.pems.is_empty() {
            return Err(OutboundError::CaEmpty {
                path: path.to_string(),
            });
        }
        Ok(roots)
    }

    pub(crate) fn parse_scoped_ca(bundle: &str) -> Result<Self, OutboundError> {
        let context = "provider CA";
        if bundle.len() > 64 * 1024 {
            return Err(OutboundError::CaTooLarge {
                path: context.into(),
            });
        }
        let roots = Self::parse(context, bundle.as_bytes())?;
        if roots.ders.len() > 8 {
            return Err(OutboundError::CaTooLarge {
                path: context.into(),
            });
        }
        for (index, der) in roots.ders.iter().enumerate() {
            let invalid = || OutboundError::CaCertificateInvalid {
                path: context.into(),
                position: index + 1,
            };
            let (remaining, certificate) =
                x509_parser::parse_x509_certificate(der).map_err(|_| invalid())?;
            if !remaining.is_empty() || !certificate.is_ca() || !certificate.validity().is_valid() {
                return Err(invalid());
            }
        }
        Ok(roots)
    }

    fn with_block(self, path: &str, position: usize, block: &Pem) -> Result<Self, OutboundError> {
        if block.label.contains("PRIVATE KEY") {
            return Err(OutboundError::CaPrivateKey {
                path: path.to_string(),
            });
        }
        if block.label != CERTIFICATE_LABEL {
            return Err(OutboundError::CaUnsupportedBlock {
                path: path.to_string(),
                position,
            });
        }
        let invalid = || OutboundError::CaCertificateInvalid {
            path: path.to_string(),
            position,
        };
        let certificate = block.parse_x509().map_err(|_| invalid())?;
        let expired = !certificate.validity().is_valid();
        let reqwest_certificate =
            reqwest::Certificate::from_der(&block.contents).map_err(|_| invalid())?;
        let pem = encode_pem(&block.contents);
        let mut certificates = self.certificates;
        certificates.push(reqwest_certificate);
        let mut pems = self.pems;
        pems.push(pem);
        let mut ders = self.ders;
        ders.push(block.contents.clone());
        Ok(Self {
            certificates,
            pems,
            ders,
            expired: self.expired + usize::from(expired),
        })
    }

    pub(crate) fn certificates(&self) -> &[reqwest::Certificate] {
        &self.certificates
    }

    pub(crate) fn only_current_authorities(&self) -> bool {
        self.expired == 0
            && self.ders.iter().all(|der| {
                x509_parser::parse_x509_certificate(der).is_ok_and(|(remaining, certificate)| {
                    remaining.is_empty()
                        && certificate
                            .basic_constraints()
                            .is_ok_and(|constraint| constraint.is_some_and(|basic| basic.value.ca))
                        && certificate.key_usage().is_ok_and(|usage| {
                            usage.is_none_or(|usage| usage.value.key_cert_sign())
                        })
                })
            })
    }

    pub(super) fn ders(&self) -> &[Vec<u8>] {
        &self.ders
    }

    pub(super) fn pems(&self) -> &[Vec<u8>] {
        &self.pems
    }

    pub(super) fn count(&self) -> usize {
        self.pems.len()
    }

    pub(super) fn expired(&self) -> usize {
        self.expired
    }
}

fn encode_pem(der: &[u8]) -> Vec<u8> {
    use base64::Engine;
    let body = base64::engine::general_purpose::STANDARD.encode(der);
    let lines = body
        .as_bytes()
        .chunks(64)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    format!("-----BEGIN {CERTIFICATE_LABEL}-----\n{lines}\n-----END {CERTIFICATE_LABEL}-----\n")
        .into_bytes()
}
