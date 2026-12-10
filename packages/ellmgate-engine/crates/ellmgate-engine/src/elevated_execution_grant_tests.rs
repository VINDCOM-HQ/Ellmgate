use base64::Engine;
use ed25519_dalek::{Signer, SigningKey};
use ellmgate_engine_config::{
    ElevatedBinding, ElevatedExecution, ElevatedMode, PrivilegeEscalation,
};
use serde_json::{Value, json};

use super::*;
use crate::config_signature::{PublicKey, TrustAnchor, derive_kid, sha256_hex};

const TENANT: &str = "11111111-2222-4333-8444-555555555555";
const SUBJECT: &str = "user-1";
const THUMBPRINT: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_THUMBPRINT: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const NONCE: &str = "bm9uY2Utbm9uY2Utbm9uY2Ut";
const IAT: u64 = 1_800_000_000;

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn signing_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn public_key(seed: u8) -> PublicKey {
    let public = b64(signing_key(seed).verifying_key().as_bytes());
    PublicKey {
        kid: derive_kid(&public).unwrap_or_default(),
        public_key: public,
    }
}

fn anchor(seed: u8) -> TrustAnchor {
    TrustAnchor {
        deployment_id: Some(String::from(TENANT)),
        ..TrustAnchor::from_key(public_key(seed))
    }
}

fn grant(mode: ElevatedMode, subject: &str, thumbprint: &str) -> ElevatedExecution {
    ElevatedExecution {
        mode,
        privilege_escalation: PrivilegeEscalation::Controls,
        bound_to: ElevatedBinding {
            subject: subject.to_string(),
            device_key_thumbprint: Some(thumbprint.to_string()),
        },
    }
}

fn body(section: &ElevatedExecution, ttl_hours: u64) -> String {
    json!({
        "formatVersion": 2,
        "version": "2026-12-09T00:00:00.000Z",
        "configTtlHours": ttl_hours,
        "elevatedExecution": serde_json::to_value(section).unwrap_or(Value::Null),
    })
    .to_string()
}

fn header(seed: u8, raw: &str, user: &str) -> String {
    let key = public_key(seed);
    let envelope = json!({
        "v": 2,
        "alg": "Ed25519",
        "typ": "config",
        "kid": key.kid,
        "tenantId": TENANT,
        "userId": user,
        "version": "2026-12-09T00:00:00.000Z",
        "iat": IAT,
        "exp": IAT + 600,
        "nonce": NONCE,
        "bodySha256": sha256_hex(raw),
    });
    let encoded = b64(envelope.to_string().as_bytes());
    let signature = signing_key(seed).sign(encoded.as_bytes());
    format!("{encoded}.{}", b64(&signature.to_bytes()))
}

fn record(section: &ElevatedExecution, thumbprint: &str) -> GrantRecord {
    let raw = body(section, 24);
    GrantRecord {
        typ: RetainedTyp::Config,
        header: header(7, &raw, SUBJECT),
        body: raw,
        nonce: Some(String::from(NONCE)),
        subject: String::from(SUBJECT),
        device_key_thumbprint: thumbprint.to_string(),
    }
}

fn retain_for(section: &ElevatedExecution, thumbprint: Option<&str>) -> Option<GrantRecord> {
    let raw = body(section, 24);
    let signed = header(7, &raw, SUBJECT);
    record_for(&Retain {
        typ: RetainedTyp::Config,
        header: Some(&signed),
        body: &raw,
        nonce: NONCE,
        subject: SUBJECT,
        device_key_thumbprint: thumbprint,
        section: Some(section),
    })
}

#[test]
fn a_grant_signed_by_the_pinned_key_and_bound_to_this_device_verifies_from_cache() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 3600
        ),
        GrantCheck::Verified(allow)
    );
}

#[test]
fn a_grant_for_another_device_is_refused() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, OTHER_THUMBPRINT);
    assert!(retain_for(&allow, Some(THUMBPRINT)).is_none());
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
}

#[test]
fn a_grant_for_another_person_is_refused() {
    let allow = grant(ElevatedMode::Allow, "user-2", THUMBPRINT);
    assert!(retain_for(&allow, Some(THUMBPRINT)).is_none());
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
}

#[test]
fn a_grant_on_a_request_no_device_key_proved_is_not_kept() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    assert!(retain_for(&allow, None).is_none());
    assert!(retain_for(&allow, Some(THUMBPRINT)).is_some());
}

#[test]
fn a_refusal_is_never_kept_as_a_grant() {
    let refuse = grant(ElevatedMode::Refuse, SUBJECT, THUMBPRINT);
    assert!(retain_for(&refuse, Some(THUMBPRINT)).is_none());
}

#[test]
fn an_unverifiable_grant_is_refused() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(9)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
    assert_eq!(
        verify_record(&kept, Some(THUMBPRINT), None, Some(&allow), IAT + 60),
        GrantCheck::Invalid
    );
    let tampered = GrantRecord {
        body: kept.body.replace("\"allow\"", "\"approve\""),
        ..kept.clone()
    };
    assert_eq!(
        verify_record(
            &tampered,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
}

#[test]
fn a_grant_older_than_the_config_lifetime_is_refused() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 24 * 3600 + 1
        ),
        GrantCheck::Invalid
    );
}

#[test]
fn a_grant_the_current_config_no_longer_carries_is_refused() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let kept = record(&allow, THUMBPRINT);
    let approve = grant(ElevatedMode::Approve, SUBJECT, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(THUMBPRINT),
            Some(&anchor(7)),
            Some(&approve),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
    assert_eq!(
        verify_record(&kept, Some(THUMBPRINT), Some(&anchor(7)), None, IAT + 60),
        GrantCheck::Invalid
    );
}

#[test]
fn a_grant_copied_to_a_machine_with_another_live_device_key_is_refused() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let kept = record(&allow, THUMBPRINT);
    assert_eq!(
        verify_record(
            &kept,
            Some(OTHER_THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
    assert_eq!(
        verify_record(&kept, None, Some(&anchor(7)), Some(&allow), IAT + 60),
        GrantCheck::Invalid
    );
}

#[test]
fn a_record_rewritten_to_name_the_live_key_still_fails_the_signed_binding() {
    let allow = grant(ElevatedMode::Allow, SUBJECT, THUMBPRINT);
    let rewritten = GrantRecord {
        device_key_thumbprint: String::from(OTHER_THUMBPRINT),
        ..record(&allow, THUMBPRINT)
    };
    assert_eq!(
        verify_record(
            &rewritten,
            Some(OTHER_THUMBPRINT),
            Some(&anchor(7)),
            Some(&allow),
            IAT + 60
        ),
        GrantCheck::Invalid
    );
}
