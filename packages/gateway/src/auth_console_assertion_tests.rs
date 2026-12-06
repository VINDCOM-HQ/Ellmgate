use axum::http::{HeaderMap, HeaderValue, Method};
use secrecy::SecretString;
use serde_json::{Value, json};

use super::tests::{
    LOCAL_ISSUER, TENANT, local_entry, managed, mint_typed, static_entry, test_key,
};
use crate::console_assertion::{
    ASSISTANT_ROUTE_PATH, AssertionRequest, AssertionTrust, CONSOLE_ASSERTION_HEADER,
    CONSOLE_ASSERTION_TYP, admit, presented,
};
use crate::error::GatewayError;
use crate::redis_support::tests::{Answer, manager};
use crate::request_facts::{PresentedToken, TokenScheme};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const SERVICE_TOKEN: &str = "console-to-gateway-service-token-0123456789abcdef";
const ASSERTION_KID: &str = "ca1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

fn key_set(keys: &[&super::tests::TestKey]) -> jsonwebtoken::jwk::JwkSet {
    serde_json::from_value(
        json!({ "keys": keys.iter().map(|key| key.jwk.clone()).collect::<Vec<_>>() }),
    )
    .unwrap_or_else(|error| panic!("jwks: {error}"))
}

fn verifier_with(
    local: &super::tests::TestKey,
    assertion: &[&super::tests::TestKey],
) -> super::JwtVerifier {
    let verifier = super::JwtVerifier::managed().unwrap_or_else(|error| panic!("{error}"));
    verifier.install(
        crate::trusted_issuers::registry::TrustedIssuerSet::new("rev-1", vec![local_entry(local)])
            .with_console_assertion_keys(key_set(assertion)),
    );
    verifier
}

fn assertion_verifier(key: &super::tests::TestKey) -> super::JwtVerifier {
    verifier_with(&test_key("local-issuer-key"), &[key])
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn assertion_claims(jti: &str) -> Value {
    let now = now();
    json!({
        "iss": LOCAL_ISSUER,
        "aud": "ellmgate-gateway",
        "sub": "admin-subject",
        "tid": TENANT,
        "client_id": "ellmgate-console",
        "auth_time": now - 60,
        "iat": now,
        "exp": now + 30,
        "jti": jti,
        "htm": "POST",
        "htp": ASSISTANT_ROUTE_PATH,
    })
}

fn service_bearer(token: &str) -> Option<PresentedToken<'_>> {
    Some(PresentedToken {
        scheme: TokenScheme::Bearer,
        token,
    })
}

struct Call<'a> {
    method: Method,
    path: &'a str,
    credential: Option<PresentedToken<'a>>,
    assertion: &'a str,
}

impl<'a> Call<'a> {
    fn assistant(assertion: &'a str) -> Self {
        Self {
            method: Method::POST,
            path: ASSISTANT_ROUTE_PATH,
            credential: service_bearer(SERVICE_TOKEN),
            assertion,
        }
    }
}

async fn admit_with(
    verifier: &super::JwtVerifier,
    call: &Call<'_>,
    replay: &redis::aio::ConnectionManager,
) -> Result<super::VerifiedToken, GatewayError> {
    let service_token = SecretString::from(SERVICE_TOKEN);
    admit(
        &AssertionRequest {
            method: &call.method,
            path: call.path,
            credential: call.credential,
            assertion: call.assertion,
        },
        &AssertionTrust {
            service_token: &service_token,
            verifier,
            replay,
        },
    )
    .await
}

fn assert_refused(result: &Result<super::VerifiedToken, GatewayError>, case: &str) {
    assert!(
        matches!(
            result,
            Err(GatewayError::Unauthenticated
                | GatewayError::TokenRejected(gateway_core::error::TokenRejection::Untrusted)
                | GatewayError::TokenRejected(gateway_core::error::TokenRejection::Expired)
                | GatewayError::TokenRejected(
                    gateway_core::error::TokenRejection::LifetimeExceeded
                ))
        ),
        "{case} must be refused as unauthenticated"
    );
}

#[tokio::test]
async fn a_signed_bound_fresh_assertion_from_the_console_is_admitted_as_that_admin() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let token = mint_typed(
        &key,
        &assertion_claims("jti-good"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let replay = manager(vec![Answer::Stored]).await?;
    let verified = admit_with(&verifier, &Call::assistant(&token), &replay).await?;
    assert_eq!(verified.claims.client_id(), Some("ellmgate-console"));
    assert_eq!(
        verified.claims.extra("htp").and_then(Value::as_str),
        Some(ASSISTANT_ROUTE_PATH)
    );
    assert!(verified.console_issued);
    assert!(!verified.delegated);
    Ok(())
}

#[tokio::test]
async fn a_replayed_assertion_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let token = mint_typed(
        &key,
        &assertion_claims("jti-replay"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let replay = manager(vec![Answer::Stored, Answer::Exists]).await?;
    assert!(
        admit_with(&verifier, &Call::assistant(&token), &replay)
            .await
            .is_ok()
    );
    let second = admit_with(&verifier, &Call::assistant(&token), &replay).await;
    assert!(matches!(second, Err(GatewayError::Unauthenticated)));
    Ok(())
}

#[tokio::test]
async fn an_unreachable_replay_cache_is_unavailable_not_an_admission() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let token = mint_typed(
        &key,
        &assertion_claims("jti-silent"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let replay = manager(vec![Answer::Silent]).await?;
    let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
    assert!(matches!(result, Err(GatewayError::ServiceUnavailable)));
    Ok(())
}

#[tokio::test]
async fn an_assertion_for_another_audience_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for audience in [
        json!("ellmgate-console"),
        json!("https://gateway.example.com"),
        json!(["ellmgate-gateway", "another-service"]),
        json!([]),
    ] {
        let mut claims = assertion_claims("jti-aud");
        claims["aud"] = audience.clone();
        let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
        let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
        assert_refused(&result, &format!("audience {audience}"));
    }
    Ok(())
}

#[tokio::test]
async fn an_expired_or_long_lived_assertion_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    let now = now();
    for (iat, exp) in [
        (now - 300, now - 240),
        (now, now + 61),
        (now, now + 3600),
        (now, now),
        (now + 600, now + 630),
    ] {
        let mut claims = assertion_claims("jti-time");
        claims["iat"] = json!(iat);
        claims["exp"] = json!(exp);
        let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
        let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
        assert_refused(&result, &format!("iat {iat} exp {exp}"));
    }
    let mut no_iat = assertion_claims("jti-no-iat");
    if let Some(object) = no_iat.as_object_mut() {
        object.remove("iat");
    }
    let token = mint_typed(&key, &no_iat, Some(CONSOLE_ASSERTION_TYP));
    assert_refused(
        &admit_with(&verifier, &Call::assistant(&token), &replay).await,
        "no iat",
    );
    Ok(())
}

#[tokio::test]
async fn a_forged_assertion_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let forger = test_key(ASSERTION_KID);
    let stranger = test_key("unknown-key");
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for (signer, case) in [(&forger, "same kid, other key"), (&stranger, "unknown kid")] {
        let token = mint_typed(
            signer,
            &assertion_claims("jti-forged"),
            Some(CONSOLE_ASSERTION_TYP),
        );
        assert_refused(
            &admit_with(&verifier, &Call::assistant(&token), &replay).await,
            case,
        );
    }
    let token = mint_typed(
        &key,
        &assertion_claims("jti-tampered"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let mut parts: Vec<String> = token.split('.').map(String::from).collect();
    let mut claims = assertion_claims("jti-tampered");
    claims["sub"] = json!("someone-else");
    parts[1] = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        serde_json::to_vec(&claims)?,
    );
    let tampered = parts.join(".");
    assert_refused(
        &admit_with(&verifier, &Call::assistant(&tampered), &replay).await,
        "tampered payload",
    );
    Ok(())
}

#[tokio::test]
async fn an_assertion_signed_by_an_issuer_that_is_not_the_console_is_refused() -> TestResult {
    let key = test_key("idp-key");
    let verifier = managed(vec![static_entry(&key)]);
    let replay = manager(vec![]).await?;
    let token = mint_typed(
        &key,
        &assertion_claims("jti-idp"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    assert_refused(
        &admit_with(&verifier, &Call::assistant(&token), &replay).await,
        "identity provider issuer",
    );
    Ok(())
}

#[tokio::test]
async fn only_the_console_assertion_type_is_an_assertion() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for typ in [Some("at+jwt"), Some("JWT"), Some("dpop+jwt"), None] {
        let token = mint_typed(&key, &assertion_claims("jti-typ"), typ);
        assert_refused(
            &admit_with(&verifier, &Call::assistant(&token), &replay).await,
            &format!("typ {typ:?}"),
        );
    }
    Ok(())
}

#[tokio::test]
async fn a_console_assertion_is_never_accepted_as_a_bearer_access_token() {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let token = mint_typed(
        &key,
        &assertion_claims("jti-bearer"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    assert!(verifier.verify(&token).await.is_err());
    assert!(verifier.verify_session(&token).await.is_err());
}

#[tokio::test]
async fn the_assertion_is_refused_on_every_route_except_the_assistant_route() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for (method, path) in [
        (Method::GET, "/v1/models"),
        (Method::GET, ASSISTANT_ROUTE_PATH),
        (Method::POST, "/v1/responses"),
        (Method::POST, "/v1/embeddings"),
        (Method::POST, "/api/v1/sessions"),
        (
            Method::POST,
            "/api/v1/sessions/00000000-0000-4000-8000-000000000001/turns",
        ),
        (Method::POST, "/api/v1/web-searches"),
        (Method::POST, "/v1/chat/completions/"),
        (Method::POST, "/V1/chat/completions"),
    ] {
        let mut claims = assertion_claims("jti-route");
        claims["htm"] = json!(method.as_str());
        claims["htp"] = json!(path);
        let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
        let call = Call {
            method: method.clone(),
            path,
            credential: service_bearer(SERVICE_TOKEN),
            assertion: &token,
        };
        let result = admit_with(&verifier, &call, &replay).await;
        assert!(
            matches!(result, Err(GatewayError::Unauthenticated)),
            "{method} {path} must refuse the assertion"
        );
    }
    Ok(())
}

#[tokio::test]
async fn an_assertion_bound_to_another_method_or_path_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for (claim, value) in [
        ("htm", json!("GET")),
        ("htm", json!("post")),
        ("htp", json!("/v1/responses")),
        (
            "htp",
            json!("https://gateway.example.com/v1/chat/completions"),
        ),
        ("htm", Value::Null),
        ("htp", Value::Null),
    ] {
        let mut claims = assertion_claims("jti-binding");
        claims[claim] = value.clone();
        let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
        let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
        assert!(
            matches!(result, Err(GatewayError::Unauthenticated)),
            "{claim} {value} must not match"
        );
    }
    Ok(())
}

#[tokio::test]
async fn an_assertion_without_a_usable_id_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    for jti in [
        json!(""),
        json!(42),
        Value::Null,
        json!("a".repeat(129)),
        json!("bad id"),
    ] {
        let mut claims = assertion_claims("unused");
        claims["jti"] = jti.clone();
        let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
        let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
        assert!(
            matches!(result, Err(GatewayError::Unauthenticated)),
            "jti {jti} must be refused"
        );
    }
    Ok(())
}

#[tokio::test]
async fn the_assertion_needs_the_console_service_credential_beside_it() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    let token = mint_typed(
        &key,
        &assertion_claims("jti-service"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let wrong = "console-to-gateway-service-token-0123456789abcdeX";
    let access_token = mint_typed(&key, &assertion_claims("jti-access"), Some("at+jwt"));
    for (credential, case) in [
        (None, "no credential"),
        (service_bearer(wrong), "wrong service token"),
        (
            service_bearer(&access_token),
            "an access token instead of the service token",
        ),
        (service_bearer(&token), "the assertion itself"),
        (
            Some(PresentedToken {
                scheme: TokenScheme::Dpop,
                token: SERVICE_TOKEN,
            }),
            "the DPoP scheme",
        ),
    ] {
        let call = Call {
            credential,
            ..Call::assistant(&token)
        };
        let result = admit_with(&verifier, &call, &replay).await;
        assert!(
            matches!(result, Err(GatewayError::Unauthenticated)),
            "{case} must be refused"
        );
    }
    Ok(())
}

#[tokio::test]
async fn a_bot_client_assertion_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    let mut claims = assertion_claims("jti-bot");
    claims["client_id"] = json!(gateway_core::bot_delegation::BOT_AZP);
    let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
    assert_refused(
        &admit_with(&verifier, &Call::assistant(&token), &replay).await,
        "bot client",
    );
    Ok(())
}

#[tokio::test]
async fn an_assertion_for_a_foreign_tenant_is_refused() -> TestResult {
    let key = test_key(ASSERTION_KID);
    let verifier = assertion_verifier(&key);
    let replay = manager(vec![]).await?;
    let mut claims = assertion_claims("jti-foreign");
    claims["tid"] = json!("22222222-3333-4444-8555-666666666666");
    let token = mint_typed(&key, &claims, Some(CONSOLE_ASSERTION_TYP));
    let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
    assert!(
        result.is_err(),
        "a foreign-tenant negative control is refused"
    );
    Ok(())
}

fn assertion_headers(values: &[&str]) -> Result<HeaderMap, Box<dyn std::error::Error>> {
    let mut headers = HeaderMap::new();
    for value in values {
        headers.append(CONSOLE_ASSERTION_HEADER, HeaderValue::from_str(value)?);
    }
    Ok(headers)
}

#[test]
fn exactly_one_non_empty_assertion_header_is_read() -> TestResult {
    assert!(matches!(presented(&assertion_headers(&[])?), Ok(None)));
    assert!(matches!(
        presented(&assertion_headers(&["a.b.c"])?),
        Ok(Some("a.b.c"))
    ));
    assert!(presented(&assertion_headers(&["a.b.c", "a.b.c"])?).is_err());
    assert!(presented(&assertion_headers(&[""])?).is_err());
    Ok(())
}

#[test]
fn the_assertion_header_and_type_are_the_documented_names() {
    assert_eq!(CONSOLE_ASSERTION_HEADER, "x-ellmgate-console-assertion");
    assert_eq!(CONSOLE_ASSERTION_TYP, "console-assertion+jwt");
    assert_eq!(ASSISTANT_ROUTE_PATH, "/v1/chat/completions");
}

fn gate_source() -> &'static str {
    include_str!("routes/mod.rs")
        .split("async fn enforce_enterprise_inner(")
        .nth(1)
        .and_then(|rest| rest.split("\n}\n").next())
        .unwrap_or_default()
}

#[test]
fn only_integration_keys_and_console_assertions_skip_the_device_proof() {
    let gate = gate_source();
    assert!(
        gate.contains("if !authed.is_integration() && !authed.is_console_assertion() {"),
        "{gate}"
    );
    assert_eq!(gate.matches("device_proof::enforce(").count(), 1, "{gate}");
}

#[test]
fn the_console_assertion_is_read_before_any_other_credential() {
    let source = include_str!("auth_context.rs");
    let body = source
        .split("async fn authenticate_request(")
        .nth(1)
        .unwrap_or_default();
    let assertion = body.find("console_assertion::presented(");
    let access = body.find("access_token(parts)");
    let integration = body.find("is_integration_token(");
    assert!(assertion.is_some() && access.is_some() && integration.is_some());
    assert!(assertion < access && access < integration);
}

#[test]
fn only_the_authenticated_assertion_path_builds_a_console_assertion_context() {
    for (path, source) in [
        ("routes/mod.rs", include_str!("routes/mod.rs")),
        ("auth.rs", include_str!("auth.rs")),
        ("device_proof.rs", include_str!("device_proof.rs")),
        ("console_assertion.rs", include_str!("console_assertion.rs")),
    ] {
        assert!(
            !source.contains("AuthContext::console_assertion"),
            "{path} must not build a console assertion context"
        );
    }
    assert_eq!(
        include_str!("auth_context.rs")
            .matches("AuthContext::console_assertion")
            .count(),
        1
    );
}

#[tokio::test]
async fn an_assertion_signed_by_the_local_issuer_key_is_refused() -> TestResult {
    let local = test_key("local-issuer-key");
    let assertion = test_key(ASSERTION_KID);
    let verifier = verifier_with(&local, &[&assertion]);
    let replay = manager(vec![]).await?;
    let token = mint_typed(
        &local,
        &assertion_claims("jti-local-key"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
    assert_refused(&result, "an assertion signed by the local issuer key");
    Ok(())
}

#[tokio::test]
async fn an_assertion_is_refused_while_the_trust_document_publishes_no_assertion_key() -> TestResult
{
    let key = test_key(ASSERTION_KID);
    let verifier = managed(vec![local_entry(&key)]);
    let replay = manager(vec![]).await?;
    let token = mint_typed(
        &key,
        &assertion_claims("jti-unpublished"),
        Some(CONSOLE_ASSERTION_TYP),
    );
    let result = admit_with(&verifier, &Call::assistant(&token), &replay).await;
    assert_refused(&result, "an assertion with no published assertion key");
    Ok(())
}

#[tokio::test]
async fn a_bearer_token_signed_with_a_console_assertion_key_is_refused() {
    let assertion = test_key(ASSERTION_KID);
    let verifier = verifier_with(&test_key("local-issuer-key"), &[&assertion]);
    let now = now();
    let access = json!({
        "iss": LOCAL_ISSUER,
        "aud": "ellmgate-gateway",
        "sub": "admin-subject",
        "tid": TENANT,
        "azp": "ellmgate-console-chat",
        "iat": now,
        "exp": now + 300,
    });
    let token = mint_typed(&assertion, &access, Some("at+jwt"));
    assert!(matches!(
        verifier.verify(&token).await,
        Err(GatewayError::Unauthenticated)
    ));
    let prefixed = test_key("ca1-not-published");
    let local_signed = verifier_with(&prefixed, &[&assertion]);
    let token = mint_typed(&prefixed, &access, Some("at+jwt"));
    assert!(matches!(
        local_signed.verify(&token).await,
        Err(GatewayError::Unauthenticated)
    ));
}
