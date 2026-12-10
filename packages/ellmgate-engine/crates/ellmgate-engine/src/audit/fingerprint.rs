use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ellmgate_engine_config::{AUDIT_FINGERPRINT_SCHEME, AuditFingerprintKey};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use std::sync::Arc;
use zeroize::Zeroizing;

const KEY_BYTES: usize = 32;
const MAX_VERSION: u32 = 1_000_000;
const ALGORITHM: &str = "hkdf-hmac-sha256";
const PATTERN_DOMAIN: &[u8] = b"ellmgate-audit-pattern-v2\n";
const FIELD_SEPARATOR: &str = "\u{1e}";

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FingerprintKey {
    version: u32,
    secret: Zeroizing<Vec<u8>>,
}

impl std::fmt::Debug for FingerprintKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("FingerprintKey")
            .field("version", &self.version)
            .finish_non_exhaustive()
    }
}

impl FingerprintKey {
    pub(crate) fn from_wire(wire: &AuditFingerprintKey) -> Option<Self> {
        if wire.scheme != AUDIT_FINGERPRINT_SCHEME
            || wire.version == 0
            || wire.version > MAX_VERSION
        {
            return None;
        }
        let secret = Zeroizing::new(URL_SAFE_NO_PAD.decode(wire.key.as_bytes()).ok()?);
        (secret.len() == KEY_BYTES).then_some(Self {
            version: wire.version,
            secret,
        })
    }
}

pub(crate) fn current_key() -> Option<Arc<FingerprintKey>> {
    crate::managed_secrets::audit_fingerprint_key()
}

pub(crate) fn pattern_fingerprint(
    key: Option<&FingerprintKey>,
    patterns: Option<&Value>,
) -> Option<String> {
    let key = key?;
    let list = patterns?.as_array()?;
    let values: Vec<&str> = list.iter().filter_map(Value::as_str).collect();
    if values.is_empty() || values.iter().any(|value| value.contains(FIELD_SEPARATOR)) {
        return None;
    }
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&key.secret).ok()?;
    mac.update(PATTERN_DOMAIN);
    mac.update(values.join(FIELD_SEPARATOR).as_bytes());
    Some(format!(
        "{ALGORITHM}:v{}:{}",
        key.version,
        hex::encode(mac.finalize().into_bytes())
    ))
}

#[cfg(test)]
#[path = "fingerprint_tests.rs"]
mod tests;
