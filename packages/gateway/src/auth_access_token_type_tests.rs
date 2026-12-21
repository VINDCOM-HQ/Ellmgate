use serde_json::{Value, json};

use super::tests::{
    LOCAL_ISSUER, TENANT, assert_unauthenticated, local_entry, managed, mint_typed, static_entry,
    test_key,
};
use crate::trusted_issuers::registry::AccessTokenProfile;

#[test]
fn explicit_null_is_distinct_from_an_omitted_type() {
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;

    let header = |json: &str| format!("{}..", URL_SAFE_NO_PAD.encode(json));
    assert!(super::omits_token_type(&header(r#"{"alg":"RS256"}"#)));
    assert!(!super::omits_token_type(&header(
        r#"{"alg":"RS256","typ":null}"#
    )));
}

fn access_claims() -> Value {
    let now = chrono::Utc::now().timestamp();
    json!({
        "iss": LOCAL_ISSUER,
        "aud": "ellmgate-gateway",
        "sub": "subject-1",
        "tid": TENANT,
        "client_id": "ellmgate-tui",
        "auth_time": now,
        "iat": now,
        "exp": now + 300,
    })
}

#[tokio::test]
async fn a_console_issued_access_token_is_typed_at_jwt() {
    let key = test_key("console-key");
    let verifier = managed(vec![local_entry(&key)]);
    for typ in ["at+jwt", "AT+JWT", "application/at+jwt"] {
        let token = mint_typed(&key, &access_claims(), Some(typ));
        assert!(verifier.verify(&token).await.is_ok(), "{typ}");
    }
}

#[tokio::test]
async fn a_console_id_token_or_untyped_token_is_never_an_api_bearer() {
    let key = test_key("console-key");
    let verifier = managed(vec![local_entry(&key)]);
    for typ in [Some("JWT"), None] {
        let token = mint_typed(&key, &access_claims(), typ);
        assert_unauthenticated(verifier.verify(&token).await);
    }
}

#[tokio::test]
async fn a_console_id_token_addressed_to_the_client_fails_the_audience_too() {
    let key = test_key("console-key");
    let verifier = managed(vec![local_entry(&key)]);
    let mut claims = access_claims();
    claims["aud"] = json!("ellmgate-tui");
    let token = mint_typed(&key, &claims, Some("at+jwt"));
    assert!(verifier.verify(&token).await.is_err());
}

#[tokio::test]
async fn a_legacy_access_token_needs_the_configured_provider_marker_and_a_compatible_type() {
    let key = test_key("idp-key");
    let verifier = managed(vec![
        static_entry(&key).with_access_token_profile(AccessTokenProfile::Entra),
    ]);
    let token = mint_typed(&key, &access_claims(), Some("JWT"));
    assert_unauthenticated(verifier.verify(&token).await);

    let mut claims = access_claims();
    claims["scp"] = json!("gateway.invoke");
    assert!(
        verifier
            .verify(&mint_typed(&key, &claims, Some("JWT")))
            .await
            .is_ok()
    );
    assert_unauthenticated(
        verifier
            .verify(&mint_typed(&key, &claims, Some("unrelated+jwt")))
            .await,
    );
}
