use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use p256::ecdsa::SigningKey;
use p256::pkcs8::EncodePrivateKey;
use serde_json::{Value, json};

use super::*;
use crate::config::OidcConfig;
use crate::trusted_issuers::registry::{TrustedIssuer, TrustedIssuerSet};

pub(super) const LOCAL_ISSUER: &str = "https://console.example.com";
pub(super) const IDP_ISSUER: &str =
    "https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/v2.0";
pub(super) const TENANT: &str = "11111111-2222-4333-8444-555555555555";
const FOREIGN_TENANT: &str = "22222222-3333-4444-8555-666666666666";

pub(super) struct TestKey {
    kid: String,
    pem: String,
    pub(super) jwk: Value,
}

pub(super) fn test_key(kid: &str) -> TestKey {
    let sk = <SigningKey as p256::elliptic_curve::Generate>::generate();
    let pem = sk
        .to_pkcs8_pem(p256::pkcs8::LineEnding::LF)
        .expect("pkcs8")
        .to_string();
    let point = sk.verifying_key().to_sec1_point(false);
    let jwk = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(point.x().expect("x")),
        "y": URL_SAFE_NO_PAD.encode(point.y().expect("y")),
        "kid": kid,
        "alg": "ES256",
        "use": "sig",
    });
    TestKey {
        kid: kid.to_string(),
        pem,
        jwk,
    }
}

fn jwks(keys: &[&TestKey]) -> JwkSet {
    serde_json::from_value(
        json!({ "keys": keys.iter().map(|key| key.jwk.clone()).collect::<Vec<_>>() }),
    )
    .expect("jwks")
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn claims(iss: &str, aud: &str) -> Value {
    json!({
        "iss": iss,
        "aud": aud,
        "sub": "subject-1",
        "tid": TENANT,
        "azp": "ellmgate-console-chat",
        "iat": now(),
        "exp": now() + 300,
        "client_id": "ellmgate-console-chat",
        "jti": "gateway-test-token",
    })
}

pub(super) fn mint(key: &TestKey, claims: &Value) -> String {
    mint_typed(key, claims, Some("at+jwt"))
}

pub(super) fn mint_typed(key: &TestKey, claims: &Value, typ: Option<&str>) -> String {
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(key.kid.clone());
    header.typ = typ.map(String::from);
    encode(
        &header,
        claims,
        &EncodingKey::from_ec_pem(key.pem.as_bytes()).expect("enc"),
    )
    .expect("encode")
}

fn identity(issuer: &str) -> IdentityClaimConfig {
    IdentityClaimConfig::new(None, None, Some(TENANT), Some(issuer)).expect("identity")
}

pub(super) fn local_entry(key: &TestKey) -> TrustedIssuer {
    static_entry(key).as_console_issuer()
}

pub(super) fn static_entry(key: &TestKey) -> TrustedIssuer {
    TrustedIssuer::inline(
        LOCAL_ISSUER,
        vec!["ellmgate-gateway".to_string()],
        identity(LOCAL_ISSUER),
        jwks(&[key]),
    )
}

pub(super) fn idp_entry(jwks_uri: &str) -> TrustedIssuer {
    TrustedIssuer::remote(
        IDP_ISSUER,
        vec!["agent-client".to_string()],
        identity(IDP_ISSUER),
        jwks_uri.to_string(),
    )
}

pub(super) fn managed(entries: Vec<TrustedIssuer>) -> JwtVerifier {
    let verifier = JwtVerifier::managed().expect("verifier");
    verifier.install(TrustedIssuerSet::new("rev-1", entries));
    verifier
}

pub(super) struct JwksServer {
    pub(super) url: String,
    hits: Arc<AtomicUsize>,
}

pub(super) async fn jwks_server(body: Value) -> JwksServer {
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    let app = Router::new().route(
        "/jwks",
        axum::routing::get(move || {
            let counter = counter.clone();
            let body = body.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                axum::Json(body)
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    JwksServer {
        url: format!("http://{addr}/jwks"),
        hits,
    }
}

fn unreachable_uri() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            drop(connection);
        }
    });
    format!("http://{addr}/jwks")
}

pub(super) fn assert_unauthenticated(result: Result<VerifiedToken, GatewayError>) {
    assert!(
        matches!(
            result,
            Err(GatewayError::Unauthenticated
                | GatewayError::TokenRejected(gateway_core::error::TokenRejection::Untrusted))
        ),
        "expected a 401 rejection"
    );
}

#[tokio::test]
async fn accepts_a_console_token_signed_by_the_inlined_keys() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let verified = verifier
        .verify(&mint(&key, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
        .await
        .expect("verified");
    assert_eq!(verified.claims.issuer(), Some(LOCAL_ISSUER));
    assert_eq!(verified.identity.issuer(), Some(LOCAL_ISSUER));
}

#[tokio::test]
async fn accepts_an_identity_provider_token_signed_by_its_remote_keys() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let verified = verifier
        .verify(&mint(&key, &claims(IDP_ISSUER, "agent-client")))
        .await
        .expect("verified");
    assert_eq!(verified.identity.issuer(), Some(IDP_ISSUER));
    assert_eq!(server.hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn trusts_the_console_and_the_identity_provider_at_the_same_time() {
    let local = test_key("local-1");
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed(vec![local_entry(&local), idp_entry(&server.url)]);
    assert!(
        verifier
            .verify(&mint(&local, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
            .await
            .is_ok()
    );
    assert!(
        verifier
            .verify(&mint(&idp, &claims(IDP_ISSUER, "agent-client")))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn caches_remote_keys_between_requests() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let token = mint(&key, &claims(IDP_ISSUER, "agent-client"));
    verifier.verify(&token).await.expect("first");
    verifier.verify(&token).await.expect("second");
    assert_eq!(server.hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn rejects_an_untrusted_issuer_without_any_outbound_fetch() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let token = mint(
        &key,
        &claims("https://attacker.example.com", "agent-client"),
    );
    assert_unauthenticated(verifier.verify(&token).await);
    assert_eq!(server.hits.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn rejects_a_token_without_an_issuer() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let mut body = claims(LOCAL_ISSUER, "ellmgate-gateway");
    body.as_object_mut().expect("object").remove("iss");
    assert_unauthenticated(verifier.verify(&mint(&key, &body)).await);
}

#[tokio::test]
async fn a_console_key_cannot_sign_for_the_identity_provider() {
    let local = test_key("shared-kid");
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed(vec![local_entry(&local), idp_entry(&server.url)]);
    let forged = mint(&local, &claims(IDP_ISSUER, "agent-client"));
    assert_unauthenticated(verifier.verify(&forged).await);
}

#[tokio::test]
async fn an_identity_provider_key_cannot_sign_for_the_console() {
    let local = test_key("local-1");
    let idp = test_key("local-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed(vec![local_entry(&local), idp_entry(&server.url)]);
    let forged = mint(&idp, &claims(LOCAL_ISSUER, "ellmgate-gateway"));
    assert_unauthenticated(verifier.verify(&forged).await);
    assert_eq!(server.hits.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn audiences_are_scoped_to_their_own_issuer() {
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed(vec![
        local_entry(&test_key("local-1")),
        idp_entry(&server.url),
    ]);
    let token = mint(&idp, &claims(IDP_ISSUER, "ellmgate-gateway"));
    assert_unauthenticated(verifier.verify(&token).await);
}

#[tokio::test]
async fn rejects_an_audience_mismatch() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    assert_unauthenticated(
        verifier
            .verify(&mint(&key, &claims(LOCAL_ISSUER, "someone-else")))
            .await,
    );
}

#[tokio::test]
async fn a_restricted_console_entry_only_accepts_the_consoles_own_clients() {
    let key = test_key("local-1");
    let entry = local_entry(&key).with_allowed_client_ids(vec![
        "ellmgate-console".to_string(),
        "ellmgate-console-chat".to_string(),
    ]);
    let verifier = managed(vec![entry]);
    let allowed = claims(LOCAL_ISSUER, "ellmgate-gateway");
    assert!(verifier.verify(&mint(&key, &allowed)).await.is_ok());

    let mut tui = claims(LOCAL_ISSUER, "ellmgate-gateway");
    tui["azp"] = json!("ellmgate-tui");
    assert_unauthenticated(verifier.verify(&mint(&key, &tui)).await);

    let mut anonymous = claims(LOCAL_ISSUER, "ellmgate-gateway");
    let anonymous_claims = anonymous.as_object_mut().expect("object");
    anonymous_claims.remove("azp");
    anonymous_claims.remove("client_id");
    assert_unauthenticated(verifier.verify(&mint(&key, &anonymous)).await);
}

#[tokio::test]
async fn required_claims_must_match_exactly() {
    let key = test_key("google-1");
    let entry =
        local_entry(&key).with_required_claims(vec![("hd".to_string(), "acme.com".to_string())]);
    let verifier = managed(vec![entry]);

    let mut workspace = claims(LOCAL_ISSUER, "ellmgate-gateway");
    workspace["hd"] = json!("acme.com");
    assert!(verifier.verify(&mint(&key, &workspace)).await.is_ok());

    let mut other = claims(LOCAL_ISSUER, "ellmgate-gateway");
    other["hd"] = json!("evil.com");
    assert_unauthenticated(verifier.verify(&mint(&key, &other)).await);

    let consumer = claims(LOCAL_ISSUER, "ellmgate-gateway");
    assert_unauthenticated(verifier.verify(&mint(&key, &consumer)).await);
}

#[tokio::test]
async fn rejects_an_hmac_token_using_the_public_key_as_a_secret() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let mut header = Header::new(Algorithm::HS256);
    header.kid = Some(key.kid.clone());
    let forged = encode(
        &header,
        &claims(LOCAL_ISSUER, "ellmgate-gateway"),
        &EncodingKey::from_secret(key.jwk.to_string().as_bytes()),
    )
    .expect("encode");
    assert_unauthenticated(verifier.verify(&forged).await);
}

#[tokio::test]
async fn a_key_is_only_used_for_the_algorithm_and_purpose_it_declares() {
    let key = test_key("local-1");
    let token = mint(&key, &claims(LOCAL_ISSUER, "ellmgate-gateway"));

    let mut mislabelled = key.jwk.clone();
    mislabelled["alg"] = json!("RS256");
    let entry = TrustedIssuer::inline(
        LOCAL_ISSUER,
        vec!["ellmgate-gateway".to_string()],
        identity(LOCAL_ISSUER),
        serde_json::from_value(json!({ "keys": [mislabelled] })).expect("jwks"),
    );
    assert_unauthenticated(managed(vec![entry]).verify(&token).await);

    let mut encryption = key.jwk.clone();
    encryption["use"] = json!("enc");
    let entry = TrustedIssuer::inline(
        LOCAL_ISSUER,
        vec!["ellmgate-gateway".to_string()],
        identity(LOCAL_ISSUER),
        serde_json::from_value(json!({ "keys": [encryption] })).expect("jwks"),
    );
    assert_unauthenticated(managed(vec![entry]).verify(&token).await);

    let mut undeclared = key.jwk.clone();
    undeclared.as_object_mut().expect("object").remove("alg");
    let entry = TrustedIssuer::inline(
        LOCAL_ISSUER,
        vec!["ellmgate-gateway".to_string()],
        identity(LOCAL_ISSUER),
        serde_json::from_value(json!({ "keys": [undeclared] })).expect("jwks"),
    );
    assert!(managed(vec![entry]).verify(&token).await.is_ok());
}

#[tokio::test]
async fn rejects_an_unsigned_token() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none","kid":"local-1"}"#);
    let payload = URL_SAFE_NO_PAD.encode(claims(LOCAL_ISSUER, "ellmgate-gateway").to_string());
    assert_unauthenticated(verifier.verify(&format!("{header}.{payload}.")).await);
}

#[tokio::test]
async fn rejects_a_token_signed_by_an_unknown_key() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let stranger = test_key("local-1");
    assert_unauthenticated(
        verifier
            .verify(&mint(&stranger, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
            .await,
    );
}

#[tokio::test]
async fn rejects_a_missing_kid() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let token = encode(
        &Header::new(Algorithm::ES256),
        &claims(LOCAL_ISSUER, "ellmgate-gateway"),
        &EncodingKey::from_ec_pem(key.pem.as_bytes()).expect("enc"),
    )
    .expect("encode");
    assert_unauthenticated(verifier.verify(&token).await);
}

#[tokio::test]
async fn honours_expiry_with_clock_skew_leeway() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let mut expired = claims(LOCAL_ISSUER, "ellmgate-gateway");
    expired["exp"] = json!(now() - 120);
    assert!(matches!(
        verifier.verify(&mint(&key, &expired)).await,
        Err(GatewayError::TokenRejected(
            gateway_core::error::TokenRejection::Expired
        ))
    ));

    let mut within = claims(LOCAL_ISSUER, "ellmgate-gateway");
    within["exp"] = json!(now() - 5);
    assert!(verifier.verify(&mint(&key, &within)).await.is_ok());
}

#[tokio::test]
async fn rejects_future_dated_tokens() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let mut nbf = claims(LOCAL_ISSUER, "ellmgate-gateway");
    nbf["nbf"] = json!(now() + 600);
    assert_unauthenticated(verifier.verify(&mint(&key, &nbf)).await);

    let mut iat = claims(LOCAL_ISSUER, "ellmgate-gateway");
    iat["iat"] = json!(now() + 600);
    assert_unauthenticated(verifier.verify(&mint(&key, &iat)).await);
}

#[tokio::test]
async fn rejects_an_oversized_token_before_decoding() {
    let verifier = managed(vec![local_entry(&test_key("local-1"))]);
    assert_unauthenticated(verifier.verify(&"a".repeat(MAX_JWT_LEN + 1)).await);
}

#[tokio::test]
async fn reports_identity_unavailable_until_trust_is_loaded() {
    let key = test_key("local-1");
    let verifier = JwtVerifier::managed().expect("verifier");
    let result = verifier
        .verify(&mint(&key, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
        .await;
    assert!(matches!(
        result,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
}

#[tokio::test]
async fn reports_identity_unavailable_when_remote_keys_cannot_be_fetched() {
    let key = test_key("idp-1");
    let verifier = managed(vec![idp_entry(&unreachable_uri())]);
    let result = verifier
        .verify(&mint(&key, &claims(IDP_ISSUER, "agent-client")))
        .await;
    assert!(matches!(
        result,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
}

#[tokio::test]
async fn an_unknown_remote_kid_refresh_is_rate_limited() {
    let known = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [known.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    verifier
        .verify(&mint(&known, &claims(IDP_ISSUER, "agent-client")))
        .await
        .expect("prime");
    for attempt in 0..5 {
        let sprayed = test_key(&format!("spray-{attempt}"));
        assert_unauthenticated(
            verifier
                .verify(&mint(&sprayed, &claims(IDP_ISSUER, "agent-client")))
                .await,
        );
    }
    assert_eq!(server.hits.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn installing_a_new_set_replaces_the_old_trust() {
    let old = test_key("local-old");
    let new = test_key("local-new");
    let verifier = managed(vec![local_entry(&old)]);
    verifier.install(TrustedIssuerSet::new("rev-2", vec![local_entry(&new)]));
    assert_unauthenticated(
        verifier
            .verify(&mint(&old, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
            .await,
    );
    assert!(
        verifier
            .verify(&mint(&new, &claims(LOCAL_ISSUER, "ellmgate-gateway")))
            .await
            .is_ok()
    );
    assert_eq!(verifier.trust().expect("trust").revision(), "rev-2");
}

#[tokio::test]
async fn removing_the_identity_provider_stops_trusting_its_tokens() {
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let local = test_key("local-1");
    let verifier = managed(vec![local_entry(&local), idp_entry(&server.url)]);
    let token = mint(&idp, &claims(IDP_ISSUER, "agent-client"));
    assert!(verifier.verify(&token).await.is_ok());
    verifier.install(TrustedIssuerSet::new("rev-2", vec![local_entry(&local)]));
    assert_unauthenticated(verifier.verify(&token).await);
}

#[tokio::test]
async fn foreign_tenant_tokens_fail_tenant_resolution_for_their_issuer() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let mut foreign = claims(LOCAL_ISSUER, "ellmgate-gateway");
    foreign["tid"] = json!(FOREIGN_TENANT);
    let verified = verifier
        .verify(&mint(&key, &foreign))
        .await
        .expect("signature valid");
    assert!(matches!(
        verified.identity.resolve_tenant(&verified.claims),
        Err(GatewayError::Unauthenticated)
    ));
}

#[path = "auth_static_discovery_tests.rs"]
mod static_discovery;

#[path = "auth_session_tests.rs"]
mod session;

#[path = "auth_credential_epoch_tests.rs"]
mod credential_epoch;

#[path = "auth_lifetime_tests.rs"]
mod lifetime;
