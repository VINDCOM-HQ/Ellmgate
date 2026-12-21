use super::*;

fn lifetime_exceeded(result: &Result<VerifiedToken, GatewayError>) -> bool {
    matches!(
        result,
        Err(GatewayError::TokenRejected(
            gateway_core::error::TokenRejection::LifetimeExceeded
        ))
    )
}

fn living(issuer: &str, audience: &str, lifetime: i64) -> Value {
    let mut claims = claims(issuer, audience);
    let issued_at = now() - 60;
    claims["iat"] = json!(issued_at);
    claims["exp"] = json!(issued_at + lifetime);
    claims
}

#[tokio::test]
async fn an_identity_provider_token_living_longer_than_a_day_is_refused() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let token = mint(
        &key,
        &living(IDP_ISSUER, "agent-client", MAX_TOKEN_LIFETIME_SECONDS + 1),
    );
    assert!(lifetime_exceeded(&verifier.verify(&token).await));
}

#[tokio::test]
async fn an_identity_provider_token_living_exactly_a_day_is_accepted() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let token = mint(
        &key,
        &living(IDP_ISSUER, "agent-client", MAX_TOKEN_LIFETIME_SECONDS),
    );
    assert!(verifier.verify(&token).await.is_ok());
}

#[tokio::test]
async fn a_console_token_living_longer_than_a_day_is_refused() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let token = mint(
        &key,
        &living(
            LOCAL_ISSUER,
            "ellmgate-gateway",
            MAX_TOKEN_LIFETIME_SECONDS + 1,
        ),
    );
    assert!(lifetime_exceeded(&verifier.verify(&token).await));
}

#[tokio::test]
async fn a_token_without_an_issue_time_is_refused_however_soon_it_expires() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    for expires_in in [60, 3600, MAX_TOKEN_LIFETIME_SECONDS + 120] {
        let mut claims = claims(LOCAL_ISSUER, "ellmgate-gateway");
        if let Some(object) = claims.as_object_mut() {
            object.remove("iat");
        }
        claims["exp"] = json!(now() + expires_in);
        assert!(
            lifetime_exceeded(&verifier.verify(&mint(&key, &claims)).await),
            "{expires_in}"
        );
    }
}

#[tokio::test]
async fn a_token_without_iat_is_bounded_from_its_nbf() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url).with_access_token_profile(
        crate::trusted_issuers::registry::AccessTokenProfile::Entra,
    )]);
    let not_before = now() - 60;
    let without_iat = |lifetime: i64| {
        let mut claims = claims(IDP_ISSUER, "agent-client");
        if let Some(object) = claims.as_object_mut() {
            object.remove("iat");
        }
        claims["nbf"] = json!(not_before);
        claims["scp"] = json!("gateway.invoke");
        claims["exp"] = json!(not_before + lifetime);
        claims
    };
    assert!(
        verifier
            .verify(&mint_typed(&key, &without_iat(3600), Some("JWT")))
            .await
            .is_ok()
    );
    assert!(lifetime_exceeded(
        &verifier
            .verify(&mint_typed(
                &key,
                &without_iat(MAX_TOKEN_LIFETIME_SECONDS + 1),
                Some("JWT")
            ))
            .await
    ));
}

#[test]
fn retention_outlasts_the_longest_token_plus_clock_skew_and_feed_staleness() {
    use crate::revocation_feed::store::{RETENTION_SECONDS, STALE_AFTER_SECONDS};
    let skew = i64::try_from(CLOCK_SKEW_SECONDS).unwrap_or(i64::MAX);
    let staleness = i64::try_from(STALE_AFTER_SECONDS).unwrap_or(i64::MAX);
    assert!(RETENTION_SECONDS >= MAX_TOKEN_LIFETIME_SECONDS + 2 * skew + staleness);
    assert_eq!(MAX_TOKEN_LIFETIME_SECONDS, 86_400);
    assert_eq!(RETENTION_SECONDS, 90_000);
}
