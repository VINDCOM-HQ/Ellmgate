use std::sync::Mutex;
#[cfg(not(any(test, feature = "testing")))]
use std::sync::OnceLock;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use zeroize::Zeroizing;

use crate::enrollment::protocol::{DeviceSigningKey, new_nonce};
use crate::enrollment::user_key_headers::canonical_htu;
use crate::enrollment::user_key_protocol::ath;

pub(crate) const DEVICE_PROOF_HEADER: &str = "x-ellmgate-device-proof";
const PROOF_TYP: &str = "dpop+jwt";
const PROOF_ALG: &str = "EdDSA";
const STORE_BINDING: &str = "gateway-device-proof-v1";
const KEY_RECORD: [&str; 1] = ["device-proof-key"];
const SEED_BYTES: usize = 32;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StoredKey {
    seed: String,
}

pub(crate) struct ProofRequest<'a> {
    pub(crate) method: &'a str,
    pub(crate) url: &'a str,
    pub(crate) access_token: &'a str,
    pub(crate) iat: u64,
    pub(crate) jti: &'a str,
}

#[cfg(not(any(test, feature = "testing")))]
fn store() -> anyhow::Result<SecureStore> {
    static STORE: OnceLock<SecureStore> = OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let binding = ellmgate_local_storage::Binding::local(String::from(STORE_BINDING))?;
    let store = crate::storage_recovery::open(
        crate::storage::data_dir().join("gateway-device-proof"),
        binding,
        "gateway-device-proof",
    )?;
    let _ = STORE.set(store.clone());
    Ok(STORE.get().cloned().unwrap_or(store))
}

#[cfg(any(test, feature = "testing"))]
fn store() -> anyhow::Result<SecureStore> {
    crate::test_store::thread_store("gateway-device-proof", STORE_BINDING, [0x5d; 32])
}

fn decode_seed(stored: &StoredKey) -> anyhow::Result<DeviceSigningKey> {
    let bytes = Zeroizing::new(
        URL_SAFE_NO_PAD
            .decode(&stored.seed)
            .map_err(|_| anyhow::anyhow!("the stored device proof key is malformed"))?,
    );
    let seed: [u8; SEED_BYTES] = bytes
        .as_slice()
        .try_into()
        .map_err(|_| anyhow::anyhow!("the stored device proof key is malformed"))?;
    Ok(DeviceSigningKey::from_seed(&Zeroizing::new(seed)))
}

fn load_or_create(store: &SecureStore) -> anyhow::Result<DeviceSigningKey> {
    if let Some(stored) = store.read_json::<StoredKey>(&KEY_RECORD)? {
        return decode_seed(&stored);
    }
    let key = DeviceSigningKey::generate()
        .ok_or_else(|| anyhow::anyhow!("the device proof key could not be generated"))?;
    let stored = StoredKey {
        seed: URL_SAFE_NO_PAD.encode(key.seed().as_ref()),
    };
    store.write_json(&KEY_RECORD, &stored)?;
    Ok(key)
}

fn cached() -> &'static Mutex<Option<DeviceSigningKey>> {
    static CACHE: Mutex<Option<DeviceSigningKey>> = Mutex::new(None);
    &CACHE
}

fn device_key() -> Option<DeviceSigningKey> {
    let mut slot = cached().lock().ok()?;
    if let Some(key) = slot.as_ref() {
        return Some(key.duplicate());
    }
    match store().and_then(|store| load_or_create(&store)) {
        Ok(key) => {
            let duplicate = key.duplicate();
            *slot = Some(key);
            Some(duplicate)
        }
        Err(error) => {
            tracing::warn!(
                event = "gateway_device_proof",
                error = %error,
                "the device proof key is unavailable"
            );
            None
        }
    }
}

fn segment(value: &serde_json::Value) -> String {
    URL_SAFE_NO_PAD.encode(value.to_string())
}

pub(crate) fn sign(key: &DeviceSigningKey, request: &ProofRequest<'_>) -> Option<String> {
    if request.jti.is_empty() {
        return None;
    }
    let token_hash = ath(request.access_token)?;
    let header = json!({
        "typ": PROOF_TYP,
        "alg": PROOF_ALG,
        "jwk": { "kty": "OKP", "crv": "Ed25519", "x": key.public_key() },
    });
    let claims = json!({
        "jti": request.jti,
        "htm": request.method.to_ascii_uppercase(),
        "htu": canonical_htu(request.url),
        "iat": request.iat,
        "ath": token_hash,
    });
    let input = format!("{}.{}", segment(&header), segment(&claims));
    let signature = key.sign_text(&input);
    Some(format!("{input}.{signature}"))
}

pub(crate) fn proof(method: &str, url: &str, access_token: &str) -> Option<String> {
    let key = device_key()?;
    let jti = new_nonce()?;
    sign(
        &key,
        &ProofRequest {
            method,
            url,
            access_token,
            iat: crate::clock::now_ms() / 1000,
            jti: &jti,
        },
    )
}

#[cfg(test)]
#[path = "gateway_device_proof_tests.rs"]
mod tests;
