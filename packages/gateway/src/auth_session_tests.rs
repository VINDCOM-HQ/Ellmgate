use super::*;

fn with_auth_time(auth_time: Option<Value>, tenant: &str) -> Value {
    let mut claims = claims(LOCAL_ISSUER, "ellmgate-gateway");
    claims["tid"] = json!(tenant);
    if let Some(auth_time) = auth_time {
        claims["auth_time"] = auth_time;
    }
    claims
}

async fn admit(verifier: &JwtVerifier, key: &TestKey, claims: &Value) -> Result<(), GatewayError> {
    let verified = verifier.verify(&mint(key, claims)).await?;
    admit_session(verifier, &verified)
}

fn managed_with(entries: Vec<TrustedIssuer>, hours: Option<u32>) -> JwtVerifier {
    let verifier = JwtVerifier::managed().expect("verifier");
    verifier.install(
        TrustedIssuerSet::new("rev-1", entries)
            .with_session_policy(crate::session_policy::SessionPolicy::from_hours(hours)),
    );
    verifier
}

#[tokio::test]
async fn a_bearer_within_the_absolute_timeout_is_admitted() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], None);
    let fresh = with_auth_time(Some(json!(now() - 3600)), TENANT);
    assert!(admit(&verifier, &key, &fresh).await.is_ok());
}

#[tokio::test]
async fn a_still_valid_bearer_past_the_absolute_timeout_is_refused_as_session_expired() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], Some(8));
    let stale = with_auth_time(Some(json!(now() - 9 * 3600)), TENANT);
    assert!(matches!(
        admit(&verifier, &key, &stale).await,
        Err(GatewayError::TokenRejected(TokenRejection::SessionExpired))
    ));
}

#[tokio::test]
async fn the_default_policy_applies_before_any_console_setting_arrives() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let stale = with_auth_time(Some(json!(now() - 25 * 3600)), TENANT);
    assert!(matches!(
        admit(&verifier, &key, &stale).await,
        Err(GatewayError::TokenRejected(TokenRejection::SessionExpired))
    ));
}

#[tokio::test]
async fn a_bearer_without_a_whole_number_auth_time_must_reauthenticate_when_required() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key).requiring_auth_time(true)], None);
    for claims in [
        with_auth_time(None, TENANT),
        with_auth_time(Some(json!("1800000000")), TENANT),
        with_auth_time(Some(json!(1.5)), TENANT),
    ] {
        assert!(matches!(
            admit(&verifier, &key, &claims).await,
            Err(GatewayError::TokenRejected(
                TokenRejection::ReauthenticationRequired
            ))
        ));
    }
}

#[tokio::test]
async fn an_explicitly_disabled_timeout_admits_any_valid_bearer() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], Some(0));
    assert!(
        admit(&verifier, &key, &with_auth_time(None, TENANT))
            .await
            .is_ok()
    );
    let ancient = with_auth_time(Some(json!(now() - 400 * 24 * 3600)), TENANT);
    assert!(admit(&verifier, &key, &ancient).await.is_ok());
}

#[tokio::test]
async fn a_foreign_tenant_bearer_is_refused_for_its_tenant_before_any_session_verdict() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], Some(1));
    let foreign = with_auth_time(Some(json!(now() - 48 * 3600)), FOREIGN_TENANT);
    let outcome = admit(&verifier, &key, &foreign).await;
    assert!(outcome.is_err());
    assert!(!matches!(
        outcome,
        Err(GatewayError::TokenRejected(
            TokenRejection::SessionExpired | TokenRejection::ReauthenticationRequired
        ))
    ));
}

async fn session_wire(
    verifier: JwtVerifier,
    token: String,
    path: &'static str,
) -> (
    axum::http::StatusCode,
    Option<String>,
    Option<String>,
    Value,
) {
    use axum::response::IntoResponse;
    use tower::ServiceExt;
    let app = Router::new()
        .route(
            "/probe",
            axum::routing::get(
                move |axum::extract::State(verifier): axum::extract::State<JwtVerifier>| async move {
                    match verifier.verify_session(&token).await {
                        Ok(_) => axum::http::StatusCode::NO_CONTENT.into_response(),
                        Err(error) => {
                            crate::auth_context::AuthRejection::for_path(error, path)
                                .into_response()
                        }
                    }
                },
            ),
        )
        .with_state(verifier);
    let request = axum::http::Request::builder()
        .uri("/probe")
        .body(axum::body::Body::empty())
        .expect("request");
    let response = app.oneshot(request).await.expect("response");
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
    };
    let status = response.status();
    let code = header("x-ellmgate-error-code");
    let cache = header("cache-control");
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, code, cache, body)
}

#[tokio::test]
async fn an_expired_session_answers_401_with_its_code_on_both_wires() {
    let key = test_key("local-1");
    for path in ["/api/v1/sessions", "/v1/chat/completions"] {
        let verifier = managed_with(vec![local_entry(&key)], Some(8));
        let stale = mint(&key, &with_auth_time(Some(json!(now() - 9 * 3600)), TENANT));
        let (status, code, cache, body) = session_wire(verifier, stale, path).await;
        assert_eq!(status, axum::http::StatusCode::UNAUTHORIZED);
        assert_eq!(code.as_deref(), Some("session_expired"));
        assert_eq!(cache.as_deref(), Some("no-store"));
        let expected = if path.starts_with("/v1/") {
            json!({ "error": {
                "message": "Your session has expired. Sign in again to continue.",
                "type": "invalid_request_error",
                "param": null,
                "code": "session_expired",
            }})
        } else {
            json!({ "error": {
                "code": "session_expired",
                "message": "Your session has expired. Sign in again to continue.",
                "status": 401,
                "details": { "reason": "absolute" },
            }})
        };
        assert_eq!(body, expected);
    }
}

#[tokio::test]
async fn a_bearer_without_auth_time_answers_401_reauthentication_required_when_required() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key).requiring_auth_time(true)], None);
    let token = mint(&key, &with_auth_time(None, TENANT));
    let (status, code, cache, body) = session_wire(verifier, token, "/api/v1/sessions").await;
    assert_eq!(status, axum::http::StatusCode::UNAUTHORIZED);
    assert_eq!(code.as_deref(), Some("reauthentication_required"));
    assert_eq!(cache.as_deref(), Some("no-store"));
    assert_eq!(body["error"]["code"], "reauthentication_required");
    assert!(body["error"].get("details").is_none());
}

#[tokio::test]
async fn a_fresh_session_passes_the_wire_check() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], None);
    let token = mint(&key, &with_auth_time(Some(json!(now() - 60)), TENANT));
    let (status, ..) = session_wire(verifier, token, "/api/v1/sessions").await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn an_issuer_without_the_requirement_admits_a_bearer_without_auth_time() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], Some(8));
    for claims in [
        with_auth_time(None, TENANT),
        with_auth_time(Some(json!("1800000000")), TENANT),
    ] {
        assert!(admit(&verifier, &key, &claims).await.is_ok());
    }
    let stale = with_auth_time(Some(json!(now() - 9 * 3600)), TENANT);
    assert!(matches!(
        admit(&verifier, &key, &stale).await,
        Err(GatewayError::TokenRejected(TokenRejection::SessionExpired))
    ));
}

#[tokio::test]
async fn an_issuer_installed_without_the_flag_does_not_require_auth_time() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    assert!(
        admit(&verifier, &key, &with_auth_time(None, TENANT))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn a_foreign_tenant_bearer_without_auth_time_is_refused_for_its_tenant() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], None);
    let foreign = with_auth_time(None, FOREIGN_TENANT);
    assert!(matches!(
        admit(&verifier, &key, &foreign).await,
        Err(GatewayError::Unauthenticated)
    ));
}

#[tokio::test]
async fn an_absent_auth_time_passes_the_wire_check_when_not_required() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key)], None);
    let token = mint(&key, &with_auth_time(None, TENANT));
    let (status, ..) = session_wire(verifier, token, "/api/v1/sessions").await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn the_requirement_follows_the_issuer_that_verified_the_bearer() {
    let local = test_key("local-1");
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed_with(
        vec![
            local_entry(&local).requiring_auth_time(true),
            idp_entry(&server.url),
        ],
        Some(8),
    );
    let console_bearer = claims(LOCAL_ISSUER, "ellmgate-gateway");
    assert!(matches!(
        admit(&verifier, &local, &console_bearer).await,
        Err(GatewayError::TokenRejected(
            TokenRejection::ReauthenticationRequired
        ))
    ));
    let idp_bearer = claims(IDP_ISSUER, "agent-client");
    assert!(admit(&verifier, &idp, &idp_bearer).await.is_ok());
    let mut stale_idp_bearer = claims(IDP_ISSUER, "agent-client");
    stale_idp_bearer["auth_time"] = json!(now() - 9 * 3600);
    assert!(matches!(
        admit(&verifier, &idp, &stale_idp_bearer).await,
        Err(GatewayError::TokenRejected(TokenRejection::SessionExpired))
    ));
}

#[tokio::test]
async fn an_identity_provider_that_supplies_auth_time_must_send_it() {
    let local = test_key("local-1");
    let idp = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [idp.jwk.clone()] })).await;
    let verifier = managed_with(
        vec![
            local_entry(&local).requiring_auth_time(true),
            idp_entry(&server.url).requiring_auth_time(true),
        ],
        None,
    );
    assert!(matches!(
        admit(&verifier, &idp, &claims(IDP_ISSUER, "agent-client")).await,
        Err(GatewayError::TokenRejected(
            TokenRejection::ReauthenticationRequired
        ))
    ));
    let mut fresh = claims(IDP_ISSUER, "agent-client");
    fresh["auth_time"] = json!(now() - 60);
    assert!(admit(&verifier, &idp, &fresh).await.is_ok());
}

#[tokio::test]
async fn a_foreign_tenant_bearer_is_refused_before_the_issuer_requirement_applies() {
    let key = test_key("local-1");
    let verifier = managed_with(vec![local_entry(&key).requiring_auth_time(true)], None);
    let foreign = with_auth_time(None, FOREIGN_TENANT);
    assert!(matches!(
        admit(&verifier, &key, &foreign).await,
        Err(GatewayError::Unauthenticated)
    ));
}
