use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

pub use ellmgate_eid::{EidKind, eid_time_ms, mint_string};

static FALLBACK_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) fn fill_unique(bytes: &mut [u8]) {
    if getrandom::getrandom(bytes).is_ok() {
        return;
    }
    fill_from_clock_and_sequence(bytes);
}

fn fill_from_clock_and_sequence(bytes: &mut [u8]) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let sequence = FALLBACK_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    for (block, chunk) in (0u64..).zip(bytes.chunks_mut(32)) {
        let digest = Sha256::new()
            .chain_update(nanos.to_le_bytes())
            .chain_update(sequence.to_le_bytes())
            .chain_update(std::process::id().to_le_bytes())
            .chain_update(block.to_le_bytes())
            .finalize();
        chunk.copy_from_slice(&digest[..chunk.len()]);
    }
}

pub fn scratch_token() -> String {
    let mut bytes = [0u8; 12];
    fill_unique(&mut bytes);
    hex::encode(bytes)
}

pub fn uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    fill_unique(&mut bytes);
    format_uuid_v4(bytes)
}

fn format_uuid_v4(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format_uuid(&bytes)
}

const NAMESPACE_URL: [u8; 16] = [
    0x6b, 0xa7, 0xb8, 0x11, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8,
];

pub fn uuid_v5_url(name: &str) -> String {
    use sha1::{Digest, Sha1};
    let mut hasher = Sha1::new();
    hasher.update(NAMESPACE_URL);
    hasher.update(name.as_bytes());
    let digest = hasher.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format_uuid(&bytes)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GatewayPrincipal {
    pub tenant: String,
    pub subject: String,
}

fn length_prefixed(value: &str) -> String {
    format!("{}:{value}", value.len())
}

fn principal_scoped_name(
    kind: &str,
    principal: &GatewayPrincipal,
    engine_session_id: &str,
) -> String {
    format!(
        "urn:ellmgate:{kind}:{}{}{}",
        length_prefixed(&principal.tenant),
        length_prefixed(&principal.subject),
        length_prefixed(engine_session_id)
    )
}

pub fn gateway_session_id(principal: &GatewayPrincipal, engine_session_id: &str) -> String {
    uuid_v5_url(&principal_scoped_name(
        "engine-session",
        principal,
        engine_session_id,
    ))
}

pub fn gateway_compaction_session_id(
    principal: &GatewayPrincipal,
    engine_session_id: &str,
) -> String {
    uuid_v5_url(&principal_scoped_name(
        "engine-compaction",
        principal,
        engine_session_id,
    ))
}

fn format_uuid(bytes: &[u8; 16]) -> String {
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

#[cfg(test)]
#[path = "id_mint_tests.rs"]
mod tests;
