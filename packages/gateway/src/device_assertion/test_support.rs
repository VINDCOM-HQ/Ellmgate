use std::collections::HashSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::Signer;
use serde_json::json;
use sha2::{Digest, Sha256};

use super::DeviceDeps;
use super::audit::RefusalAudit;
use super::message::{assertion_message, ath, canonical_htu};
use super::nonce::{NonceOutcome, NonceStore};
use crate::revocation_feed::store::RevocationStore;
use crate::trusted_issuers::anchor::ConsoleAnchor;
use crate::trusted_issuers::signature::{TrustAnchor, parse_anchor};
use crate::trusted_issuers::test_signer::TrustSigner;

pub const TENANT: &str = "deployment-tenant";
pub const NOW: u64 = 1_800_000_000;
pub const SUBJECT: &str = "a1b2c3d4-0000-4000-8000-00000000a001";
pub const OTHER_SUBJECT: &str = "a1b2c3d4-0000-4000-8000-00000000a002";
pub const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
pub const USER_KEY_ID: &str = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
pub const DEVICE_THUMBPRINT: &str = "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc";
pub const BEARER: &str = "test-bearer-user-a-0001";
pub const HTU: &str = "https://gw.example.com/api/v1/chat";

pub struct Device {
    key: ed25519_dalek::SigningKey,
    pub public: String,
    pub thumbprint: String,
}

impl Device {
    pub fn new(seed: u8) -> Self {
        let key = ed25519_dalek::SigningKey::from_bytes(&[seed; 32]);
        let public = URL_SAFE_NO_PAD.encode(key.verifying_key().to_bytes());
        let input = format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{public}"}}"#);
        let thumbprint = URL_SAFE_NO_PAD.encode(Sha256::digest(input.as_bytes()));
        Self {
            key,
            public,
            thumbprint,
        }
    }

    pub fn assertion(&self, method: &str, htu: &str, bearer: &str, ts: u64, nonce: &str) -> String {
        self.assertion_over(method, &canonical_htu(htu), bearer, ts, nonce)
    }

    pub fn assertion_over(
        &self,
        method: &str,
        signed_htu: &str,
        bearer: &str,
        ts: u64,
        nonce: &str,
    ) -> String {
        let message =
            assertion_message(method, signed_htu, &ath(bearer), ts, nonce).unwrap_or_default();
        let signature = URL_SAFE_NO_PAD.encode(self.key.sign(message.as_bytes()).to_bytes());
        format!("{ts}.{nonce}.{signature}")
    }
}

#[derive(Clone, Copy)]
pub enum Binding {
    MachineAttested(u64),
    Asserted,
    UserEnrollment,
    BotReplica,
}

pub struct CertSpec<'a> {
    pub subject: &'a str,
    pub binding: Binding,
    pub iat: u64,
    pub lifetime: u64,
}

impl Default for CertSpec<'_> {
    fn default() -> Self {
        Self {
            subject: SUBJECT,
            binding: Binding::MachineAttested(NOW - 60),
            iat: NOW - 10,
            lifetime: 3600,
        }
    }
}

fn rfc3339(seconds: u64) -> String {
    i64::try_from(seconds)
        .ok()
        .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

pub fn cert(signer: &TrustSigner, device: &Device, spec: &CertSpec<'_>) -> String {
    let exp = spec.iat + spec.lifetime;
    let (binding, attested_at, user_key_id, user_key_thumbprint) = match spec.binding {
        Binding::MachineAttested(at) => (
            "machine_attested",
            Some(rfc3339(at)),
            USER_KEY_ID,
            device.thumbprint.clone(),
        ),
        Binding::Asserted => ("asserted", None, USER_KEY_ID, device.thumbprint.clone()),
        Binding::UserEnrollment => (
            "user_enrollment",
            None,
            ENROLLMENT,
            device.thumbprint.clone(),
        ),
        Binding::BotReplica => ("bot_replica", None, ENROLLMENT, device.thumbprint.clone()),
    };
    let device_key_thumbprint = match spec.binding {
        Binding::UserEnrollment | Binding::BotReplica => device.thumbprint.clone(),
        _ => DEVICE_THUMBPRINT.to_string(),
    };
    let body = json!({
        "v": 1,
        "userKeyId": user_key_id,
        "userKeyPub": device.public,
        "userKeyThumbprint": user_key_thumbprint,
        "enrollmentId": ENROLLMENT,
        "deviceKeyThumbprint": device_key_thumbprint,
        "binding": binding,
        "attestedAt": attested_at,
        "notAfter": rfc3339(exp),
    })
    .to_string();
    let header = signer.sign_envelope(
        &body,
        "device-cert-v1",
        spec.iat,
        json!({
            "typ": "device_cert",
            "userId": spec.subject,
            "aud": "gateway",
            "exp": exp,
        }),
    );
    format!("{}.{header}", URL_SAFE_NO_PAD.encode(body.as_bytes()))
}

pub fn nonce(index: u8) -> String {
    URL_SAFE_NO_PAD.encode([index; 16])
}

#[derive(Default)]
pub struct MemoryNonces {
    seen: Mutex<HashSet<String>>,
    down: AtomicBool,
}

impl MemoryNonces {
    pub fn is_empty(&self) -> bool {
        self.seen
            .lock()
            .map(|seen| seen.is_empty())
            .unwrap_or(false)
    }

    pub fn go_down(&self) {
        self.down.store(true, Ordering::SeqCst);
    }
}

#[async_trait]
impl NonceStore for MemoryNonces {
    async fn reserve(&self, key: &str) -> NonceOutcome {
        if self.down.load(Ordering::SeqCst) {
            return NonceOutcome::Unavailable;
        }
        match self.seen.lock() {
            Ok(mut seen) => {
                if seen.insert(key.to_string()) {
                    NonceOutcome::Fresh
                } else {
                    NonceOutcome::Replayed
                }
            }
            Err(_) => NonceOutcome::Unavailable,
        }
    }
}

pub fn anchor_for(signer: &TrustSigner) -> TrustAnchor {
    let tenant_id = Some(TENANT.to_string());
    parse_anchor(&signer.pin()).map_or_else(
        || TrustAnchor {
            v: 0,
            tenant_id: tenant_id.clone(),
            keys: Vec::new(),
        },
        |pinned| TrustAnchor {
            tenant_id: tenant_id.clone(),
            ..pinned
        },
    )
}

pub struct Harness {
    pub deps: DeviceDeps,
    pub nonces: Arc<MemoryNonces>,
    pub revocations: RevocationStore,
}

pub fn harness(signer: Option<&TrustSigner>) -> Harness {
    harness_announcing(signer, &[])
}

pub fn harness_announcing(signer: Option<&TrustSigner>, announced: &[&str]) -> Harness {
    let anchor = ConsoleAnchor::new();
    if let Some(signer) = signer {
        let announced: std::collections::BTreeSet<String> =
            announced.iter().map(|kid| (*kid).to_string()).collect();
        anchor.publish(&anchor_for(signer), &announced);
    }
    let nonces = Arc::new(MemoryNonces::default());
    let revocations = RevocationStore::new();
    revocations.mark_synced(NOW);
    let deps = DeviceDeps::new(
        anchor,
        revocations.clone(),
        nonces.clone(),
        RefusalAudit::disabled(),
    );
    Harness {
        deps,
        nonces,
        revocations,
    }
}

#[derive(Default)]
pub struct DeviceHeaderValues {
    pub cert: Option<String>,
    pub assertion: Option<String>,
}

pub fn headers(values: &DeviceHeaderValues) -> axum::http::HeaderMap {
    let mut map = axum::http::HeaderMap::new();
    if let Some(cert) = &values.cert
        && let Ok(value) = cert.parse()
    {
        map.insert(super::headers::DEVICE_CERT_HEADER, value);
    }
    if let Some(assertion) = &values.assertion
        && let Ok(value) = assertion.parse()
    {
        map.insert(super::headers::DEVICE_ASSERTION_HEADER, value);
    }
    map
}
