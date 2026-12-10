use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer, SigningKey};
use ellmgate_local_storage::device_key::{MacPurpose, purpose_mac_hex};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(crate) const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const SEED_DOMAIN: &str = "ed25519-seed:v1";
const DEVICE_ID_HEX: usize = 64;
const SUBJECT_HEX: usize = 32;

pub(crate) struct RecordSigner {
    key: SigningKey,
    public_key: String,
}

pub(crate) struct RecordFields<'a> {
    pub device_id: &'a str,
    pub agent_type: &'a str,
    pub sequence: u64,
    pub prev: &'a str,
    pub subject: Option<&'a str>,
    pub event: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SignedRecord {
    pub line: String,
    pub hash: String,
}

fn lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn canonical_agent(agent_type: &str) -> bool {
    matches!(agent_type, "tui" | "desktop" | "vscode")
}

fn compact_object(event: &str) -> bool {
    event.starts_with('{')
        && event.ends_with('}')
        && !event.contains('\n')
        && !event.contains('\r')
        && serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(event).is_ok()
}

pub(crate) fn hash_of(body: &str) -> String {
    hex::encode(Sha256::digest(body.as_bytes()))
}

impl RecordSigner {
    pub(crate) fn from_seed(seed: &[u8; 32]) -> Self {
        let key = SigningKey::from_bytes(seed);
        let public_key = URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes());
        Self { key, public_key }
    }

    pub(crate) fn from_integrity_key(integrity_key: &str) -> Option<Self> {
        let seed_hex = Zeroizing::new(purpose_mac_hex(
            integrity_key,
            MacPurpose::AuditRecordSigning,
            SEED_DOMAIN,
        )?);
        let mut seed = Zeroizing::new([0u8; 32]);
        hex::decode_to_slice(seed_hex.as_str(), seed.as_mut()).ok()?;
        Some(Self::from_seed(&seed))
    }

    pub(crate) fn public_key(&self) -> &str {
        &self.public_key
    }

    pub(crate) fn body(&self, fields: &RecordFields<'_>) -> Option<String> {
        let subject_valid = fields
            .subject
            .is_none_or(|subject| lower_hex(subject, SUBJECT_HEX));
        let valid = lower_hex(fields.device_id, DEVICE_ID_HEX)
            && canonical_agent(fields.agent_type)
            && lower_hex(fields.prev, GENESIS.len())
            && subject_valid
            && compact_object(fields.event);
        if !valid {
            return None;
        }
        let subject = fields
            .subject
            .map_or_else(|| String::from("null"), |subject| format!("\"{subject}\""));
        Some(format!(
            "{{\"v\":1,\"deviceId\":\"{}\",\"agentType\":\"{}\",\"sequence\":{},\"prev\":\"{}\",\"key\":\"{}\",\"subject\":{subject},\"event\":{}}}",
            fields.device_id,
            fields.agent_type,
            fields.sequence,
            fields.prev,
            self.public_key,
            fields.event
        ))
    }

    pub(crate) fn sign_text(&self, text: &str) -> String {
        URL_SAFE_NO_PAD.encode(self.key.sign(text.as_bytes()).to_bytes())
    }

    pub(crate) fn sign(&self, fields: &RecordFields<'_>) -> Option<SignedRecord> {
        let body = self.body(fields)?;
        let signature = URL_SAFE_NO_PAD.encode(self.key.sign(body.as_bytes()).to_bytes());
        let hash = hash_of(&body);
        let open = body.strip_suffix('}')?;
        Some(SignedRecord {
            line: format!("{open},\"sig\":\"{signature}\"}}"),
            hash,
        })
    }
}

#[cfg(test)]
#[path = "record_tests.rs"]
pub(crate) mod tests;
