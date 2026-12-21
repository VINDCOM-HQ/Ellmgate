use super::*;
use axum::Json;
use axum::routing::get;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use gateway_core::error::TokenRejection;
use jsonwebtoken::{EncodingKey, Header, encode};
use p256::ecdsa::SigningKey;
use p256::pkcs8::EncodePrivateKey;
use serde_json::json;

const AUDIENCE: &str = "ellmgate-gateway";
const KNOWN_KID: &str = "known-kid";

struct TestKey {
    pem: String,
    x: String,
    y: String,
}

fn generate_key() -> TestKey {
    let signing = <SigningKey as p256::elliptic_curve::Generate>::generate();
    let pem = signing
        .to_pkcs8_pem(p256::pkcs8::LineEnding::LF)
        .expect("pkcs8 pem")
        .to_string();
    let point = signing.verifying_key().to_sec1_point(false);
    TestKey {
        pem,
        x: URL_SAFE_NO_PAD.encode(point.x().expect("x")),
        y: URL_SAFE_NO_PAD.encode(point.y().expect("y")),
    }
}

struct IdentityProvider {
    discovery_url: String,
    issuer: String,
}

async fn serve_identity_provider(published: &TestKey) -> IdentityProvider {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let jwks_uri = format!("{base}/jwks");
    let issuer = base.clone();
    let jwks = json!({
        "keys": [{
            "kty": "EC",
            "crv": "P-256",
            "kid": KNOWN_KID,
            "alg": "ES256",
            "use": "sig",
            "x": published.x,
            "y": published.y,
        }]
    });
    let app = axum::Router::new()
        .route(
            "/.well-known/openid-configuration",
            get(move || {
                let jwks_uri = jwks_uri.clone();
                let issuer = issuer.clone();
                async move { Json(json!({ "issuer": issuer, "jwks_uri": jwks_uri })) }
            }),
        )
        .route(
            "/jwks",
            get(move || {
                let jwks = jwks.clone();
                async move { Json(jwks) }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    IdentityProvider {
        discovery_url: format!("{base}/.well-known/openid-configuration"),
        issuer: base,
    }
}

fn verifier_for(provider: &IdentityProvider) -> JwtVerifier {
    JwtVerifier::new(OidcConfig {
        discovery_url: Some(provider.discovery_url.clone()),
        issuer: Some(provider.issuer.clone()),
        audience: Some(AUDIENCE.into()),
        additional_audiences: vec![],
        identity: IdentityClaimConfig::default(),
        access_token_profile: Default::default(),
    })
    .expect("verifier")
}

fn sign(key: &TestKey, kid: &str, issuer: &str, expires_in: i64) -> String {
    let now = chrono::Utc::now().timestamp();
    let mut header = Header::new(jsonwebtoken::Algorithm::ES256);
    header.kid = Some(kid.to_string());
    header.typ = Some("at+jwt".into());
    let claims = json!({
        "sub": "user-1",
        "iss": issuer,
        "aud": AUDIENCE,
        "iat": now - 600,
        "exp": now + expires_in,
        "client_id": AUDIENCE,
        "jti": "test-token",
    });
    encode(
        &header,
        &claims,
        &EncodingKey::from_ec_pem(key.pem.as_bytes()).expect("encoding key"),
    )
    .expect("sign")
}

fn rejection_of(result: Result<VerifiedToken, GatewayError>) -> GatewayError {
    result.expect_err("token unexpectedly verified")
}

#[tokio::test]
async fn a_valid_token_still_verifies() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let token = sign(&key, KNOWN_KID, &provider.issuer, 600);
    assert!(verifier.verify(&token).await.is_ok());
}

#[tokio::test]
async fn an_expired_but_genuine_token_is_reported_as_expired() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let token = sign(&key, KNOWN_KID, &provider.issuer, -3600);
    assert!(matches!(
        rejection_of(verifier.verify(&token).await),
        GatewayError::TokenRejected(TokenRejection::Expired)
    ));
}

#[tokio::test]
async fn a_token_signed_by_a_key_the_identity_provider_does_not_publish_is_untrusted() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let token = sign(
        &key,
        "kid-from-another-identity-provider",
        &provider.issuer,
        600,
    );
    assert!(matches!(
        rejection_of(verifier.verify(&token).await),
        GatewayError::TokenRejected(TokenRejection::Untrusted)
    ));
}

#[tokio::test]
async fn an_unknown_key_seen_while_refreshes_are_rate_limited_is_not_called_untrusted() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let first = sign(&key, "unknown-kid-one", &provider.issuer, 600);
    assert!(matches!(
        rejection_of(verifier.verify(&first).await),
        GatewayError::TokenRejected(TokenRejection::Untrusted)
    ));
    let second = sign(&key, "unknown-kid-two", &provider.issuer, 600);
    assert!(matches!(
        rejection_of(verifier.verify(&second).await),
        GatewayError::Unauthenticated
    ));
}

#[tokio::test]
async fn an_expired_forgery_is_never_reported_as_merely_expired() {
    let published = generate_key();
    let forger = generate_key();
    let provider = serve_identity_provider(&published).await;
    let verifier = verifier_for(&provider);
    let token = sign(&forger, KNOWN_KID, &provider.issuer, -3600);
    assert!(matches!(
        rejection_of(verifier.verify(&token).await),
        GatewayError::TokenRejected(TokenRejection::Untrusted)
    ));
}

#[tokio::test]
async fn a_token_from_another_issuer_is_untrusted() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let token = sign(&key, KNOWN_KID, "https://elsewhere.test.invalid", 600);
    assert!(matches!(
        rejection_of(verifier.verify(&token).await),
        GatewayError::TokenRejected(TokenRejection::Untrusted)
    ));
}

#[tokio::test]
async fn an_expired_token_for_another_issuer_is_untrusted_not_expired() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    let token = sign(&key, KNOWN_KID, "https://elsewhere.test.invalid", -3600);
    assert!(matches!(
        rejection_of(verifier.verify(&token).await),
        GatewayError::TokenRejected(TokenRejection::Untrusted)
    ));
}

#[tokio::test]
async fn a_malformed_token_stays_a_generic_rejection() {
    let key = generate_key();
    let provider = serve_identity_provider(&key).await;
    let verifier = verifier_for(&provider);
    assert!(matches!(
        rejection_of(verifier.verify("not-a-jwt").await),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn only_signature_issuer_and_audience_failures_count_as_untrusted() {
    use jsonwebtoken::errors::ErrorKind;
    assert!(matches!(
        rejection_for_decode_error(&ErrorKind::ExpiredSignature),
        GatewayError::TokenRejected(TokenRejection::Expired)
    ));
    for kind in [
        ErrorKind::InvalidSignature,
        ErrorKind::InvalidIssuer,
        ErrorKind::InvalidAudience,
    ] {
        assert!(matches!(
            rejection_for_decode_error(&kind),
            GatewayError::TokenRejected(TokenRejection::Untrusted)
        ));
    }
    for kind in [
        ErrorKind::InvalidToken,
        ErrorKind::ImmatureSignature,
        ErrorKind::InvalidAlgorithm,
    ] {
        assert!(matches!(
            rejection_for_decode_error(&kind),
            GatewayError::Unauthenticated
        ));
    }
}
