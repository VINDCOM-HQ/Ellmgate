use serde::Deserialize;

use super::*;
use crate::device_assertion::message::{assertion_message, ath, verify_assertion};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BotAssertionVector {
    method: String,
    htu: String,
    raw_query: String,
    canonical_query: String,
    bearer: String,
    ts: u64,
    nonce: String,
    public_key: String,
    message: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Vectors {
    bot_assertion: BotAssertionVector,
    duplicate_queries: Vec<String>,
}

fn vectors() -> Vectors {
    let raw = include_str!("../../../platform-core/test/fixtures/enrollment/canonical-query.json");
    serde_json::from_str(raw).unwrap_or_else(|error| panic!("{error}"))
}

fn canonical(raw: &str) -> String {
    canonical_query(raw).unwrap_or_else(|| panic!("canonical query for {raw:?}"))
}

fn bound(htu: &str, query: Option<&str>) -> String {
    bound_htu(htu, query).unwrap_or_else(|| panic!("bound htu"))
}

#[test]
fn matches_the_shared_fixture_byte_for_byte() {
    let vector = vectors().bot_assertion;
    assert_eq!(canonical(&vector.raw_query), vector.canonical_query);
}

#[test]
fn a_query_that_repeats_a_key_however_encoded_has_no_canonical_form() {
    let duplicates = vectors().duplicate_queries;
    assert!(!duplicates.is_empty());
    for raw in duplicates {
        assert_eq!(canonical_query(&raw), None, "{raw}");
        assert_eq!(
            bound_htu("https://gw.example.com/v1/sessions", Some(&raw)),
            None,
            "{raw}"
        );
    }
}

#[test]
fn the_fixture_signature_verifies_over_the_query_bound_target() {
    let vector = vectors().bot_assertion;
    let message = assertion_message(
        &vector.method,
        &bound(&vector.htu, Some(&vector.raw_query)),
        &ath(&vector.bearer),
        vector.ts,
        &vector.nonce,
    )
    .unwrap_or_default();
    assert_eq!(message, vector.message);
    let key = crate::device_assertion::cert::verifying_key(&vector.public_key)
        .unwrap_or_else(|| panic!("fixture key"));
    let bytes =
        crate::trusted_issuers::signature::b64url_decode(&vector.signature).unwrap_or_default();
    let signature =
        ed25519_dalek::Signature::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}"));
    assert!(verify_assertion(&key, &signature, &message));
    let unbound = assertion_message(
        &vector.method,
        &bound(&vector.htu, None),
        &ath(&vector.bearer),
        vector.ts,
        &vector.nonce,
    )
    .unwrap_or_default();
    assert!(!verify_assertion(&key, &signature, &unbound));
}

#[test]
fn an_absent_or_empty_query_leaves_the_target_bare() {
    for raw in ["", "&", "&&"] {
        assert_eq!(canonical(raw), "", "{raw:?}");
        assert_eq!(
            bound("https://gw.example.com/v1/models", Some(raw)),
            "https://gw.example.com/v1/models"
        );
    }
}

#[test]
fn decodes_like_url_search_params_and_encodes_like_encode_uri_component() {
    assert_eq!(canonical("k"), "k=");
    assert_eq!(canonical("a=1=2"), "a=1%3D2");
    assert_eq!(canonical("x=%zz"), "x=%25zz");
    assert_eq!(canonical("x=%FF"), "x=%EF%BF%BD");
    assert_eq!(canonical("x=-_.!~*'()"), "x=-_.!~*'()");
    assert_eq!(canonical("x=%20+"), "x=%20%20");
}

#[test]
fn sorts_keys_by_utf16_code_units_as_javascript_does() {
    assert_eq!(
        canonical("%EF%BD%A1=1&%F0%9F%98%80=1"),
        "%F0%9F%98%80=1&%EF%BD%A1=1"
    );
    assert_eq!(canonical("b=1&c=2&a=1"), "a=1&b=1&c=2");
}
