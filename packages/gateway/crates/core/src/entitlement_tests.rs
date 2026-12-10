use super::*;
use ed25519_dalek::{Signer, SigningKey};

const VECTOR_PEM: &str = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAbCy8D8ZjWfDIleCkzozguPlZ9HOkk7IgzLwKF4TYH7o=\n-----END PUBLIC KEY-----\n";
const VECTOR_PAYLOAD: &str = "eyJ2IjoxLCJ0ZW5hbnRJZCI6IjExMTExMTExLTIyMjItNDMzMy04NDQ0LTU1NTU1NTU1NTU1NSIsImRlcGxveW1lbnRJZCI6ImRwbF9jb250cmFjdF92ZWN0b3IiLCJ0aWVyIjoiZW50ZXJwcmlzZSIsIm1vZHVsZXMiOlsiYWR2aXNvciIsImNvbGxlY3RpdmUtaW50ZWxsaWdlbmNlIiwiY29uc29sZS1hc3Npc3RhbnQiLCJkYXRhLXByb3RlY3Rpb24iLCJvYnNlcnZhYmlsaXR5Iiwic2hhZG93LWFpIl0sImZlYXR1cmVzIjp7ImNvbnNvbGVBc3Npc3RhbnQiOnRydWUsImJhc2ljU2VjcmV0U2Nhbm5pbmciOnRydWUsIm9pZGNTc28iOnRydWUsInNpZW1FeHBvcnQiOnRydWUsImF1ZGl0RXhwb3J0Ijp0cnVlLCJzZXNzaW9uT2JzZXJ2YWJpbGl0eSI6dHJ1ZSwib2JzZXJ2YWJpbGl0eUV4cGxvcmUiOnRydWUsIm9ic2VydmFiaWxpdHlMb2dzIjp0cnVlLCJvYnNlcnZhYmlsaXR5QWxlcnRzIjp0cnVlLCJhdWRpdFRyYWlsIjp0cnVlLCJhZHZpc29yIjp0cnVlLCJkYXRhUHJvdGVjdGlvbiI6dHJ1ZSwic2hhZG93QWkiOnRydWUsInByaW9yaXR5U3VwcG9ydCI6dHJ1ZSwiY3VzdG9tTW9kZWxzIjp0cnVlLCJoaXZlTWluZCI6dHJ1ZSwid2ViVGhyZWF0RmVlZHMiOnRydWUsImJvdEhvc3RzIjp0cnVlLCJldmFsdWF0aW9ucyI6dHJ1ZSwiZ2F0ZXdheVJlcXVlc3RMb2ciOnRydWUsImRvY3VtZW50UmVuZGVyaW5nIjp0cnVlfSwiaXNzdWVkQXQiOiIyMDI2LTAxLTAxVDAwOjAwOjAwLjAwMFoiLCJleHBpcmVzQXQiOiIyMDk5LTAxLTAxVDAwOjAwOjAwLjAwMFoiLCJub25jZSI6ImNvbnRyYWN0LXZlY3Rvci1ub25jZS0wMDAxIn0";
const VECTOR_SIGNATURE: &str =
    "baqj_uycqgZ33cER9-WNzpc23Cxx0DQlEmhDxFopIRUiVu9oCEohvAjpDe9XbyWp6YuogEy7tBV7Z2Q0rHuPAA";
const VECTOR_KID: &str = "dpl_contract_vector";
const VECTOR_TENANT: &str = "11111111-2222-4333-8444-555555555555";
const FOREIGN_TENANT: &str = "99999999-2222-4333-8444-555555555555";
const SPKI_ED25519_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

fn vector_token() -> SignedEntitlementToken {
    SignedEntitlementToken {
        payload: VECTOR_PAYLOAD.to_string(),
        signature: VECTOR_SIGNATURE.to_string(),
        kid: VECTOR_KID.to_string(),
    }
}

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-06-21T00:00:00Z")
        .expect("fixed timestamp parses")
        .with_timezone(&Utc)
}

fn signing_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn pem_for(key: &SigningKey) -> String {
    let der: Vec<u8> = SPKI_ED25519_PREFIX
        .iter()
        .copied()
        .chain(key.verifying_key().to_bytes())
        .collect();
    format!(
        "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
        STANDARD.encode(der)
    )
}

fn claims_json(version: u32, tenant: &str) -> serde_json::Value {
    serde_json::json!({
        "v": version,
        "tenantId": tenant,
        "deploymentId": "dpl_test",
        "tier": "enterprise",
        "modules": ["observability", "shadow-ai"],
        "features": { "dataProtection": true },
        "issuedAt": "2026-01-01T00:00:00.000Z",
        "expiresAt": "2099-01-01T00:00:00.000Z",
        "nonce": "test-nonce-0000000001",
    })
}

fn sign(key: &SigningKey, kid: &str, claims: &serde_json::Value) -> SignedEntitlementToken {
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    let signature = URL_SAFE_NO_PAD.encode(key.sign(payload.as_bytes()).to_bytes());
    SignedEntitlementToken {
        payload,
        signature,
        kid: kid.to_string(),
    }
}

fn key_set_json(entries: &[(&str, &str, &str)]) -> String {
    serde_json::Value::Array(
        entries
            .iter()
            .map(|(kid, pem, status)| {
                serde_json::json!({ "kid": kid, "publicKeyPem": pem, "status": status })
            })
            .collect(),
    )
    .to_string()
}

fn lookup_from(
    pairs: &'static [(&'static str, &'static str)],
) -> impl Fn(&'static str) -> Option<String> {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.to_string())
    }
}

fn pinned(config: &EntitlementConfig) -> &PinnedKeySet {
    match &config.keys {
        PinnedKeys::Pinned(keys) => keys,
        other => panic!("expected pinned keys, got {other:?}"),
    }
}

#[test]
fn verifies_the_activation_contract_vector() {
    let claims = verify_entitlement_token(&vector_token(), VECTOR_PEM, now())
        .expect("activation-server token verifies in the gateway");
    assert_eq!(claims.v, 1);
    assert_eq!(claims.tenant_id, VECTOR_TENANT);
    assert_eq!(claims.tier, "enterprise");
    assert!(claims.grants_module("shadow-ai"));
    assert!(claims.grants_module("observability"));
    assert!(claims.grants_feature("siemExport"));
    assert!(claims.grants_feature("dataProtection"));
    assert!(!claims.grants_module("nonexistent"));
    assert!(!claims.grants_feature("nonexistentFeature"));
}

#[test]
fn the_vector_carries_no_retired_modules_or_features() {
    let claims = verify_entitlement_token(&vector_token(), VECTOR_PEM, now())
        .expect("activation-server token verifies in the gateway");
    assert!(!claims.grants_module("appsec"));
    for retired in ["sast", "customBranding", "appsec"] {
        assert!(!claims.features.contains_key(retired), "{retired}");
    }
}

#[test]
fn feature_gate_is_fail_closed_without_a_token() {
    assert!(!token_grants_feature(None, "dataProtection"));
}

#[test]
fn module_gate_is_fail_closed_without_a_token() {
    assert!(!token_grants_module(None, "observability"));
}

#[test]
fn grants_module_matches_the_exact_module_id() {
    let claims = EntitlementClaims {
        v: 1,
        tenant_id: "tenant".to_string(),
        deployment_id: "deployment".to_string(),
        tier: "enterprise".to_string(),
        modules: vec!["shadow-ai".to_string()],
        features: HashMap::new(),
        issued_at: "2026-01-01T00:00:00Z".to_string(),
        expires_at: "2099-01-01T00:00:00Z".to_string(),
        nonce: "nonce".to_string(),
    };
    assert!(claims.grants_module("shadow-ai"));
    assert!(!claims.grants_module("shadow"));
    assert!(!claims.grants_module("observability"));
}

fn tampered(text: &str) -> String {
    let replacement = if text.starts_with('A') { "B" } else { "A" };
    format!("{replacement}{}", &text[1..])
}

#[test]
fn rejects_a_tampered_signature() {
    let mut token = vector_token();
    token.signature = tampered(&token.signature);
    assert_eq!(
        verify_entitlement_token(&token, VECTOR_PEM, now()),
        Err(EntitlementError::BadSignature)
    );
}

#[test]
fn rejects_a_tampered_payload() {
    let mut token = vector_token();
    token.payload = tampered(&token.payload);
    assert!(verify_entitlement_token(&token, VECTOR_PEM, now()).is_err());
}

#[test]
fn rejects_when_expired() {
    let future = DateTime::parse_from_rfc3339("2200-01-01T00:00:00Z")
        .expect("timestamp")
        .with_timezone(&Utc);
    assert_eq!(
        verify_entitlement_token(&vector_token(), VECTOR_PEM, future),
        Err(EntitlementError::Expired)
    );
}

#[test]
fn rejects_a_malformed_public_key() {
    assert_eq!(
        verify_entitlement_token(&vector_token(), "not a pem", now()),
        Err(EntitlementError::BadPublicKey)
    );
}

#[test]
fn verifies_a_dotenv_quoted_pem_with_escaped_newlines() {
    let escaped = VECTOR_PEM.replace('\n', "\\n");
    let claims = verify_entitlement_token(&vector_token(), &escaped, now())
        .expect("dotenv-quoted PEM must verify the same token as a multiline PEM");
    assert_eq!(claims.tenant_id, VECTOR_TENANT);
    let config = EntitlementConfig {
        keys: PinnedKeys::Pinned(PinnedKeySet::single(&escaped).expect("escaped PEM parses")),
        tenant_id: None,
    };
    assert_eq!(
        evaluate(&config, Some(&vector_token()), now()),
        EntitlementDecision::Allow
    );
}

#[test]
fn verifies_a_pem_wrapped_in_dotenv_quotes() {
    let quoted = format!("\"{}\"", VECTOR_PEM.replace('\n', "\\n"));
    verify_entitlement_token(&vector_token(), &quoted, now())
        .expect("surrounding dotenv quotes must not prevent verification");
}

#[test]
fn allows_when_no_public_key_is_pinned() {
    assert_eq!(
        evaluate(&EntitlementConfig::unpinned(), None, now()),
        EntitlementDecision::Allow
    );
}

#[test]
fn denies_everything_when_the_pinned_configuration_is_invalid() {
    let config = EntitlementConfig {
        keys: PinnedKeys::Invalid,
        tenant_id: None,
    };
    assert_eq!(
        evaluate(&config, Some(&vector_token()), now()),
        EntitlementDecision::Deny("invalid_entitlement")
    );
    assert!(verified_claims(&config, Some(&vector_token()), now()).is_none());
}

#[test]
fn denies_a_missing_token_when_a_key_is_pinned() {
    let config = EntitlementConfig::from_lookup(lookup_from(&[(PUBLIC_KEY_PEM_ENV, VECTOR_PEM)]))
        .expect("single PEM parses");
    assert_eq!(
        evaluate(&config, None, now()),
        EntitlementDecision::Deny("missing_entitlement")
    );
}

#[test]
fn denies_an_invalid_token() {
    let mut token = vector_token();
    token.signature = tampered(&token.signature);
    let config = EntitlementConfig::from_lookup(lookup_from(&[(PUBLIC_KEY_PEM_ENV, VECTOR_PEM)]))
        .expect("single PEM parses");
    assert_eq!(
        evaluate(&config, Some(&token), now()),
        EntitlementDecision::Deny("invalid_entitlement")
    );
}

#[test]
fn the_single_key_configuration_is_a_one_element_set_that_accepts_any_kid() {
    let config = EntitlementConfig::from_lookup(lookup_from(&[(PUBLIC_KEY_PEM_ENV, VECTOR_PEM)]))
        .expect("single PEM parses");
    assert_eq!(pinned(&config).keys.len(), 1);
    let mut token = vector_token();
    token.kid = "dpl_any_kid".to_string();
    assert_eq!(
        evaluate(&config, Some(&token), now()),
        EntitlementDecision::Allow
    );
}

#[test]
fn a_key_set_rejects_an_unknown_kid() {
    let other = pem_for(&signing_key(7));
    let keys = PinnedKeySet::from_json(&key_set_json(&[("dpl_other", &other, "active")]))
        .expect("key set parses");
    assert_eq!(
        verify_entitlement_token_with(&vector_token(), &keys, None, now()),
        Err(EntitlementError::UnknownKid)
    );
}

#[test]
fn a_key_set_accepts_a_token_signed_by_the_second_pinned_kid() {
    let other = pem_for(&signing_key(7));
    let keys = PinnedKeySet::from_json(&key_set_json(&[
        ("dpl_current", &other, "active"),
        (VECTOR_KID, VECTOR_PEM, "active"),
    ]))
    .expect("key set parses");
    let claims = verify_entitlement_token_with(&vector_token(), &keys, Some(VECTOR_TENANT), now())
        .expect("second pinned kid verifies");
    assert!(claims.grants_module("shadow-ai"));

    let next = signing_key(9);
    let rotated = PinnedKeySet::from_json(&key_set_json(&[
        (VECTOR_KID, VECTOR_PEM, "active"),
        ("dpl_next", &pem_for(&next), "active"),
    ]))
    .expect("rotated key set parses");
    let token = sign(&next, "dpl_next", &claims_json(1, VECTOR_TENANT));
    assert!(verify_entitlement_token_with(&token, &rotated, Some(VECTOR_TENANT), now()).is_ok());
}

#[test]
fn a_kid_selects_its_own_key_and_never_falls_back_to_another_pinned_kid() {
    let other = pem_for(&signing_key(7));
    let keys = PinnedKeySet::from_json(&key_set_json(&[(VECTOR_KID, &other, "active")]))
        .expect("key set parses");
    assert_eq!(
        verify_entitlement_token_with(&vector_token(), &keys, None, now()),
        Err(EntitlementError::BadSignature)
    );
}

#[test]
fn rejects_an_unsupported_token_version() {
    let key = signing_key(3);
    let keys = PinnedKeySet::from_json(&key_set_json(&[("dpl_test", &pem_for(&key), "active")]))
        .expect("key set parses");
    let token = sign(&key, "dpl_test", &claims_json(2, VECTOR_TENANT));
    assert_eq!(
        verify_entitlement_token_with(&token, &keys, Some(VECTOR_TENANT), now()),
        Err(EntitlementError::UnsupportedVersion)
    );
    let current = sign(&key, "dpl_test", &claims_json(1, VECTOR_TENANT));
    assert!(verify_entitlement_token_with(&current, &keys, Some(VECTOR_TENANT), now()).is_ok());
}

#[test]
fn rejects_a_foreign_tenant_token_as_a_negative_control() {
    let keys = PinnedKeySet::single(VECTOR_PEM).expect("PEM parses");
    assert_eq!(
        verify_entitlement_token_with(&vector_token(), &keys, Some(FOREIGN_TENANT), now()),
        Err(EntitlementError::TenantMismatch)
    );
    assert!(
        verify_entitlement_token_with(
            &vector_token(),
            &keys,
            Some(&VECTOR_TENANT.to_uppercase()),
            now()
        )
        .is_ok()
    );
}

#[test]
fn a_configured_tenant_denies_foreign_tenant_tokens_in_every_gate() {
    let config = EntitlementConfig::from_lookup(lookup_from(&[
        (PUBLIC_KEY_PEM_ENV, VECTOR_PEM),
        (TENANT_ID_ENV, FOREIGN_TENANT),
    ]))
    .expect("config parses");
    assert_eq!(
        evaluate(&config, Some(&vector_token()), now()),
        EntitlementDecision::Deny("invalid_entitlement")
    );
    assert!(verified_claims(&config, Some(&vector_token()), now()).is_none());
}

#[test]
fn parses_the_activation_deployment_key_listing_and_skips_retired_keys() {
    let listing = serde_json::json!({
        "keys": [
            { "kid": VECTOR_KID, "publicKeyPem": VECTOR_PEM, "status": "active" },
            { "kid": "dpl_old", "publicKeyPem": pem_for(&signing_key(5)), "status": "retired" },
        ]
    })
    .to_string();
    let keys = PinnedKeySet::from_json(&listing).expect("wrapped listing parses");
    assert_eq!(keys.keys.len(), 1);
    let retired_token = sign(&signing_key(5), "dpl_old", &claims_json(1, VECTOR_TENANT));
    assert_eq!(
        verify_entitlement_token_with(&retired_token, &keys, None, now()),
        Err(EntitlementError::UnknownKid)
    );
}

#[test]
fn the_key_set_and_the_single_pem_combine() {
    let other = pem_for(&signing_key(7));
    let json = key_set_json(&[("dpl_other", &other, "active")]);
    let config = EntitlementConfig::from_lookup(move |name| match name {
        PUBLIC_KEYS_ENV => Some(json.clone()),
        PUBLIC_KEY_PEM_ENV => Some(VECTOR_PEM.to_string()),
        _ => None,
    })
    .expect("combined config parses");
    assert_eq!(pinned(&config).keys.len(), 2);
    assert_eq!(
        evaluate(&config, Some(&vector_token()), now()),
        EntitlementDecision::Allow
    );
}

#[test]
fn rejects_malformed_entitlement_configuration() {
    let bad_pem = EntitlementConfig::from_lookup(lookup_from(&[(PUBLIC_KEY_PEM_ENV, "nope")]));
    assert!(matches!(
        bad_pem,
        Err(EntitlementConfigError::BadPublicKey { kid: None })
    ));
    let bad_json = EntitlementConfig::from_lookup(lookup_from(&[(PUBLIC_KEYS_ENV, "{not json")]));
    assert!(matches!(
        bad_json,
        Err(EntitlementConfigError::MalformedKeySet)
    ));
    let bad_tenant = EntitlementConfig::from_lookup(lookup_from(&[
        (PUBLIC_KEY_PEM_ENV, VECTOR_PEM),
        (TENANT_ID_ENV, "tenant-one"),
    ]));
    assert!(matches!(
        bad_tenant,
        Err(EntitlementConfigError::BadTenantId)
    ));
    assert!(matches!(
        PinnedKeySet::from_json("[]"),
        Err(EntitlementConfigError::EmptyKeySet)
    ));
    let duplicate = key_set_json(&[
        (VECTOR_KID, VECTOR_PEM, "active"),
        (VECTOR_KID, VECTOR_PEM, "active"),
    ]);
    assert!(matches!(
        PinnedKeySet::from_json(&duplicate),
        Err(EntitlementConfigError::DuplicateKid(_))
    ));
    let bad_entry = key_set_json(&[("dpl_bad", "not a pem", "active")]);
    assert!(matches!(
        PinnedKeySet::from_json(&bad_entry),
        Err(EntitlementConfigError::BadPublicKey { kid: Some(_) })
    ));
}

#[test]
fn an_empty_environment_leaves_entitlement_unpinned() {
    let config = EntitlementConfig::from_lookup(lookup_from(&[
        (PUBLIC_KEY_PEM_ENV, ""),
        (PUBLIC_KEYS_ENV, "  "),
    ]))
    .expect("empty values are absent");
    assert!(matches!(config.keys, PinnedKeys::Unpinned));
    assert_eq!(config.tenant_id, None);
}
