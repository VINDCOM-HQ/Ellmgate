use serde_json::json;

use super::{Expectation, TrustScope, inspect, verify_signed};
use crate::trusted_issuers::signature::{SignatureFailure, TrustAnchor, parse_anchor};
use crate::trusted_issuers::test_support::TrustSigner;

const TENANT: &str = "deployment-tenant";
const IAT: u64 = 1_800_000_000;
const BODY: &str = r#"{"v":2,"revocations":[],"nextCursor":null,"pollIntervalSeconds":30}"#;

fn anchor(signer: &TrustSigner) -> TrustAnchor {
    let pinned = parse_anchor(&signer.pin()).unwrap_or_else(|| panic!("the pin parses"));
    TrustAnchor {
        tenant_id: Some(TENANT.to_string()),
        ..pinned
    }
}

fn feed(trust: TrustScope) -> Expectation<'static> {
    Expectation {
        typ: "revocation",
        user_id: Some("gateway"),
        version: "revocation-v2",
        audience: "gateway",
        max_lifetime_seconds: 300,
        nonce_allowed: false,
        trust,
    }
}

fn signed(signer: &TrustSigner, overrides: serde_json::Value) -> String {
    let mut base = json!({
        "typ": "revocation",
        "version": "revocation-v2",
        "aud": "gateway",
        "exp": IAT + 300,
    });
    if let (Some(target), Some(extra)) = (base.as_object_mut(), overrides.as_object()) {
        for (key, value) in extra {
            target.insert(key.clone(), value.clone());
        }
    }
    signer.sign_envelope(BODY, "revocation-v2", IAT, base)
}

#[test]
fn a_feed_signed_by_the_anchor_key_verifies() {
    let signer = TrustSigner::new(7);
    let header = signed(&signer, json!({}));
    let result = verify_signed(
        Some(&header),
        BODY,
        &anchor(&signer),
        &feed(TrustScope::ChainAllowed),
        IAT + 5,
    );
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn a_rotated_key_is_trusted_through_its_chain_only_when_the_scope_allows_it() {
    let pinned = TrustSigner::new(7);
    let rotated = TrustSigner::new(8);
    let header = signed(
        &rotated,
        json!({ "chain": [pinned.endorse(&rotated, TENANT)] }),
    );
    let chained = verify_signed(
        Some(&header),
        BODY,
        &anchor(&pinned),
        &feed(TrustScope::ChainAllowed),
        IAT + 5,
    );
    assert!(chained.is_ok(), "{chained:?}");
    let anchored = verify_signed(
        Some(&header),
        BODY,
        &anchor(&pinned),
        &feed(TrustScope::AnchorOnly),
        IAT + 5,
    );
    assert_eq!(anchored.err(), Some(SignatureFailure::MalformedEnvelope));
}

#[test]
fn an_unknown_signer_is_reported_after_every_other_check_passes() {
    let pinned = TrustSigner::new(7);
    let stranger = TrustSigner::new(9);
    let header = signed(&stranger, json!({}));
    let expectation = feed(TrustScope::AnchorOnly);
    assert!(inspect(Some(&header), BODY, &anchor(&pinned), &expectation, IAT + 5).is_ok());
    assert_eq!(
        verify_signed(Some(&header), BODY, &anchor(&pinned), &expectation, IAT + 5).err(),
        Some(SignatureFailure::UnknownKey)
    );
}

#[test]
fn purpose_audience_version_principal_and_nonce_are_all_bound() {
    let signer = TrustSigner::new(7);
    let expectation = feed(TrustScope::ChainAllowed);
    for (name, overrides, failure) in [
        (
            "typ",
            json!({ "typ": "gateway_trust" }),
            SignatureFailure::WrongType,
        ),
        (
            "version",
            json!({ "version": "revocation-v1" }),
            SignatureFailure::WrongType,
        ),
        (
            "audience",
            json!({ "aud": "console" }),
            SignatureFailure::WrongType,
        ),
        (
            "no audience",
            json!({ "aud": null }),
            SignatureFailure::WrongType,
        ),
        (
            "principal",
            json!({ "userId": "someone" }),
            SignatureFailure::WrongType,
        ),
        (
            "nonce",
            json!({ "nonce": "AAAAAAAAAAAAAAAAAAAAAA" }),
            SignatureFailure::MalformedEnvelope,
        ),
        (
            "tenant",
            json!({ "tenantId": "foreign-tenant" }),
            SignatureFailure::TenantMismatch,
        ),
        (
            "lifetime",
            json!({ "exp": IAT + 301 }),
            SignatureFailure::MalformedEnvelope,
        ),
    ] {
        let header = signed(&signer, overrides);
        assert_eq!(
            verify_signed(Some(&header), BODY, &anchor(&signer), &expectation, IAT + 5).err(),
            Some(failure),
            "{name}"
        );
    }
}

#[test]
fn an_anchor_without_a_deployment_verifies_nothing() {
    let signer = TrustSigner::new(7);
    let header = signed(&signer, json!({}));
    let unbound = TrustAnchor {
        tenant_id: None,
        ..anchor(&signer)
    };
    assert_eq!(
        verify_signed(
            Some(&header),
            BODY,
            &unbound,
            &feed(TrustScope::ChainAllowed),
            IAT + 5
        )
        .err(),
        Some(SignatureFailure::TenantMismatch)
    );
}

#[test]
fn an_altered_body_is_refused() {
    let signer = TrustSigner::new(7);
    let header = signed(&signer, json!({}));
    assert_eq!(
        verify_signed(
            Some(&header),
            "{}",
            &anchor(&signer),
            &feed(TrustScope::ChainAllowed),
            IAT + 5
        )
        .err(),
        Some(SignatureFailure::BodyMismatch)
    );
}

#[test]
fn an_envelope_with_an_unknown_member_is_refused() {
    let signer = TrustSigner::new(7);
    let header = signed(&signer, json!({ "extra": true }));
    let result = verify_signed(
        Some(&header),
        BODY,
        &anchor(&signer),
        &feed(TrustScope::ChainAllowed),
        IAT + 5,
    );
    assert!(result.is_err(), "{result:?}");
}

#[test]
fn a_recovery_key_must_match_the_console_shape() {
    let signer = TrustSigner::new(7);
    let kid = signer.kid.clone();
    let public_key = "A".repeat(43);
    let sig = "B".repeat(86);
    let decodes = |recovery: serde_json::Value| {
        let header = signed(&signer, json!({ "recovery": recovery }));
        header
            .split('.')
            .next()
            .and_then(crate::trusted_issuers::signature::decode_envelope)
            .is_some()
    };
    assert!(decodes(json!({ "kid": kid, "publicKey": public_key })));
    assert!(decodes(
        json!({ "kid": kid, "publicKey": public_key, "endorsedBy": kid, "sig": sig })
    ));
    assert!(!decodes(
        json!({ "kid": kid, "publicKey": public_key, "endorsedBy": kid })
    ));
    assert!(!decodes(
        json!({ "kid": kid, "publicKey": public_key, "note": "x" })
    ));
    assert!(!decodes(
        json!({ "kid": "not-a-kid", "publicKey": public_key })
    ));
    assert!(!decodes(json!("a string")));
}
