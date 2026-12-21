use std::future::Future;
use std::net::SocketAddr;

use axum::extract::{ConnectInfo, FromRef, FromRequestParts};
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use tracing::warn;
use uuid::Uuid;

use crate::admin::ValidatedIntegrationKey;
use crate::auth::{AuthedUser, JwtVerifier, MAX_JWT_LEN};
use crate::error::{GatewayError, TokenRejection};
use crate::ids::{TenantId, UserId};
use crate::request_facts::{PresentedToken, TokenScheme};
use crate::sender_constraint::{Presentation, ProofTarget};
use crate::state::AppState;
use gateway_core::error_family::ErrorFamily;

pub use gateway_core::auth_context::{
    AuthContext, AuthMethod, ServicePrincipalKind, USAGE_SOURCE_EVALUATION,
    allowlisted_client_type, client_type_from_client_header, hash_integration_token,
};

const INTEGRATION_TOKEN_PREFIX: &str = "igk_";

#[derive(Debug)]
pub struct AuthRejection {
    pub error: GatewayError,
    pub family: ErrorFamily,
}

impl AuthRejection {
    #[must_use]
    pub fn for_path(error: GatewayError, path: &str) -> Self {
        Self {
            error,
            family: ErrorFamily::of_path(path),
        }
    }
}

impl IntoResponse for AuthRejection {
    fn into_response(self) -> Response {
        self.error.into_response_for(self.family)
    }
}

fn access_token(parts: &Parts) -> Result<PresentedToken<'_>, AuthRejection> {
    let path = parts.uri.path();
    let presented = crate::request_facts::presented_token(&parts.headers)
        .ok_or_else(|| AuthRejection::for_path(GatewayError::Unauthenticated, path))?;
    if presented.token.len() > MAX_JWT_LEN {
        return Err(AuthRejection::for_path(GatewayError::Unauthenticated, path));
    }
    Ok(presented)
}

#[must_use]
pub fn request_htu(parts: &Parts, state: &AppState) -> String {
    let peer = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|connect| connect.0);
    let trusted = crate::request_facts::peer_is_trusted(peer, &state.trusted_proxies.0);
    crate::dpop::reconstruct_listener_htu(
        &parts.uri,
        &parts.headers,
        trusted,
        parts
            .extensions
            .get::<crate::inbound_tls::DirectTls>()
            .is_some(),
    )
}

pub(crate) async fn authenticate_presented(
    parts: &Parts,
    state: &AppState,
    presented: PresentedToken<'_>,
) -> Result<AuthedUser, GatewayError> {
    let htu = request_htu(parts, state);
    let verifier = JwtVerifier::from_ref(state);
    crate::auth::authenticate_access_token_explained(
        &verifier,
        &state.admin,
        &state.rate_limiter,
        state.device.revocations(),
        &Presentation {
            token: presented,
            target: ProofTarget {
                method: &parts.method,
                htu: &htu,
                headers: &parts.headers,
            },
            replay: state.rate_limiter.redis(),
        },
    )
    .await
}

async fn authenticate_console_assertion(
    parts: &Parts,
    state: &AppState,
    assertion: &str,
) -> Result<AuthedUser, GatewayError> {
    let verifier = JwtVerifier::from_ref(state);
    crate::console_assertion::authenticate(
        &crate::console_assertion::AssertionRequest {
            method: &parts.method,
            path: parts.uri.path(),
            credential: crate::request_facts::presented_token(&parts.headers),
            assertion,
        },
        &crate::console_assertion::AssertionTrust {
            service_token: &state.console_token.0,
            verifier: &verifier,
            replay: state.rate_limiter.redis(),
        },
        &crate::console_assertion::PrincipalSources {
            resolver: &state.admin,
            cache: &state.rate_limiter,
            revocations: state.device.revocations(),
        },
    )
    .await
}

fn is_integration_token(token: &str) -> bool {
    token.starts_with(INTEGRATION_TOKEN_PREFIX) || !token.contains('.')
}

async fn validate_integration_token_with<F, Fut>(
    token: &str,
    validate: F,
) -> Result<ValidatedIntegrationKey, GatewayError>
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<ValidatedIntegrationKey, GatewayError>>,
{
    let hash = hash_integration_token(token);
    validate(hash).await.map_err(|error| match error {
        GatewayError::AdminConsoleUnavailable => GatewayError::AdminConsoleUnavailable,
        GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled) => {
            GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled)
        }
        _ => GatewayError::Unauthenticated,
    })
}

async fn authenticate_integration_token_with<F, Fut>(
    token: &str,
    validate: F,
) -> Result<AuthContext, GatewayError>
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<ValidatedIntegrationKey, GatewayError>>,
{
    let validated = validate_integration_token_with(token, validate).await?;
    let user = authed_from_integration(&validated)?;
    Ok(AuthContext::integration(user, validated)
        .with_integration_digest(hash_integration_token(token)))
}

fn authed_from_integration(
    validated: &ValidatedIntegrationKey,
) -> Result<AuthedUser, GatewayError> {
    let tenant = Uuid::parse_str(&validated.tenant_id).map_err(|_| {
        warn!("integration key tenant id not a UUID");
        GatewayError::Unauthenticated
    })?;
    let user = Uuid::parse_str(&validated.acting_user_id).map_err(|_| {
        warn!("integration key acting user id not a UUID");
        GatewayError::Unauthenticated
    })?;
    Ok(AuthedUser::from_integration(
        TenantId::new(tenant),
        UserId::new(user),
        validated.label.clone(),
    ))
}

pub(crate) fn cached_auth_context(parts: &Parts) -> Option<AuthContext> {
    parts.extensions.get::<AuthContext>().cloned()
}

fn declared_client_type(parts: &Parts) -> Option<&'static str> {
    parts
        .headers
        .get(ellmgate_engine_api::version::CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(client_type_from_client_header)
}

impl FromRequestParts<AppState> for AuthContext {
    type Rejection = AuthRejection;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(cached) = cached_auth_context(parts) {
            return Ok(cached);
        }
        let authed = authenticate_request(parts, state).await?;
        Ok(authed.with_client_type(declared_client_type(parts)))
    }
}

async fn authenticate_request(
    parts: &mut Parts,
    state: &AppState,
) -> Result<AuthContext, AuthRejection> {
    let path = parts.uri.path().to_string();
    let assertion = crate::console_assertion::presented(&parts.headers)
        .map_err(|error| AuthRejection::for_path(error, &path))?;
    if let Some(assertion) = assertion {
        return authenticate_console_assertion(parts, state, assertion)
            .await
            .map(AuthContext::console_assertion)
            .map_err(|error| AuthRejection::for_path(error, &path));
    }
    let presented = access_token(parts)?;
    if is_integration_token(presented.token) {
        if presented.scheme != TokenScheme::Bearer {
            return Err(AuthRejection::for_path(
                GatewayError::TokenRejected(TokenRejection::DpopBindingInvalid),
                &path,
            ));
        }
        return authenticate_integration_token_with(presented.token, |hash| async move {
            state.admin.validate_integration_key(&hash).await
        })
        .await
        .map_err(|error| AuthRejection::for_path(error, &path));
    }

    let user = authenticate_presented(parts, state, presented)
        .await
        .map_err(|error| AuthRejection::for_path(error, &path))?;
    Ok(AuthContext::oidc(user))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::body::{Body, to_bytes};
    use axum::extract::{Request as AxumRequest, State};
    use axum::http::{HeaderValue, Request, StatusCode};
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    fn validated_key(label: &str, allowed_model_ids: &[&str]) -> ValidatedIntegrationKey {
        ValidatedIntegrationKey {
            key_id: Uuid::new_v4(),
            tenant_id: Uuid::new_v4().to_string(),
            acting_user_id: Uuid::new_v4().to_string(),
            agent_registration_id: None,
            role_ids: Vec::new().into(),
            label: label.to_string(),
            allowed_model_ids: allowed_model_ids
                .iter()
                .map(|model| model.to_string())
                .collect::<Vec<_>>()
                .into(),
            rate_limit_rpm: None,
            ip_allowlist: Vec::new().into(),
            mcp_server_names: Vec::new().into(),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: true,
        }
    }

    #[test]
    fn hash_integration_token_is_hex_sha256() {
        let hash = hash_integration_token("igk_test");
        assert_eq!(hash.len(), 64);
    }

    #[test]
    fn integration_tokens_are_recognised_by_their_prefix() {
        assert!(is_integration_token("igk_abc"));
        assert!(!is_integration_token("eyJhbGciOiJIUzI1NiJ9.e30.sig"));
    }

    #[test]
    fn the_access_token_requires_the_bearer_or_dpop_scheme() {
        let request = Request::builder()
            .header("authorization", "Basic abc")
            .body(())
            .expect("request");
        let (parts, _) = request.into_parts();
        let rejection = access_token(&parts).expect_err("basic auth must be rejected");
        assert!(matches!(rejection.error, GatewayError::Unauthenticated));
        assert_eq!(rejection.family, ErrorFamily::House);
    }

    fn rejection_on(path: &str, token: &str) -> AuthRejection {
        let request = Request::builder()
            .uri(path)
            .header(
                "authorization",
                HeaderValue::from_str(&format!("Bearer {token}")).expect("header"),
            )
            .header("x-ellmgate-compat", "openai")
            .body(())
            .expect("request");
        let (parts, _) = request.into_parts();
        access_token(&parts).expect_err("oversized token must be rejected")
    }

    #[test]
    fn the_rejection_format_follows_the_route_family_not_the_credential() {
        let oversized_integration = format!("igk_{}", "x".repeat(MAX_JWT_LEN));
        let oversized_jwt = format!("eyJ.{}.sig", "x".repeat(MAX_JWT_LEN));
        for token in [&oversized_integration, &oversized_jwt] {
            assert_eq!(
                rejection_on("/api/v1/sessions", token).family,
                ErrorFamily::House
            );
            assert_eq!(
                rejection_on("/v1/chat/completions", token).family,
                ErrorFamily::OpenAi
            );
        }
    }

    #[test]
    fn the_access_token_accepts_either_scheme_case_insensitively() {
        for (value, scheme) in [
            ("Bearer token", TokenScheme::Bearer),
            ("bearer token", TokenScheme::Bearer),
            ("DPoP token", TokenScheme::Dpop),
        ] {
            let request = Request::builder()
                .header("authorization", value)
                .body(())
                .expect("request");
            let (parts, _) = request.into_parts();
            let presented = access_token(&parts).expect("token");
            assert_eq!((presented.token, presented.scheme), ("token", scheme));
        }
    }

    #[test]
    fn an_already_resolved_context_is_reused_instead_of_revalidated() {
        let user = AuthedUser::from_integration(
            TenantId::new(Uuid::new_v4()),
            UserId::new(Uuid::new_v4()),
            String::from("n8n"),
        );
        let context = AuthContext::integration(user, validated_key("n8n", &["model-a"]));
        let request = Request::builder().body(()).expect("request");
        let (mut parts, _) = request.into_parts();
        assert!(cached_auth_context(&parts).is_none());
        parts.extensions.insert(context.clone());
        let cached = cached_auth_context(&parts).expect("cached context");
        assert_eq!(cached.integration_key_id(), context.integration_key_id());
        assert_eq!(cached.tenant(), context.tenant());
    }

    #[test]
    fn the_extractor_consults_the_cache_before_validating_a_key() {
        let source = include_str!("auth_context.rs");
        let body = source
            .split("async fn from_request_parts(")
            .nth(1)
            .expect("extractor body");
        let cache_pos = body.find("cached_auth_context(").expect("cache lookup");
        let validate_pos = body
            .find("authenticate_integration_token_with(")
            .expect("integration validation");
        assert!(
            cache_pos < validate_pos,
            "the cache must be consulted before a key is revalidated"
        );
    }

    #[test]
    fn the_enterprise_gate_publishes_the_resolved_context_for_handlers() {
        let source = include_str!("routes/mod.rs");
        let body = source
            .split("async fn enforce_enterprise_inner(")
            .nth(1)
            .expect("gate body");
        let insert_pos = body
            .find("extensions_mut().insert(authed)")
            .expect("gate must publish the resolved context");
        let run_pos = body
            .find("next.run(request)")
            .expect("gate must run the inner service");
        assert!(
            insert_pos < run_pos,
            "the context must be published before the request is handed on"
        );
    }

    #[tokio::test]
    async fn integration_permissions_are_revalidated_for_each_request() {
        let validation_count = AtomicUsize::new(0);
        let first = validate_integration_token_with("igk_test", |_| async {
            validation_count.fetch_add(1, Ordering::SeqCst);
            Ok(validated_key("before", &["model-a"]))
        })
        .await
        .expect("first validation");
        let second = validate_integration_token_with("igk_test", |_| async {
            validation_count.fetch_add(1, Ordering::SeqCst);
            Ok(validated_key("after", &["model-b"]))
        })
        .await
        .expect("second validation");

        assert_eq!(validation_count.load(Ordering::SeqCst), 2);
        assert_eq!(first.allowed_model_ids.as_ref(), &["model-a"]);
        assert_eq!(second.allowed_model_ids.as_ref(), &["model-b"]);
    }

    #[tokio::test]
    async fn integration_revocation_is_enforced_on_the_next_request() {
        validate_integration_token_with("igk_test", |_| async {
            Ok(validated_key("active", &["model-a"]))
        })
        .await
        .expect("active key");

        let rejection = validate_integration_token_with("igk_test", |_| async {
            Err(GatewayError::Unauthenticated)
        })
        .await
        .expect_err("revoked key must fail closed");

        assert!(matches!(rejection, GatewayError::Unauthenticated));
    }

    #[tokio::test]
    async fn a_key_for_a_disabled_person_is_refused_as_user_disabled_on_chat() {
        let rejection = validate_integration_token_with("igk_test", |_| async {
            Err(GatewayError::Forbidden(
                crate::error::ForbiddenReason::UserDisabled,
            ))
        })
        .await
        .expect_err("a disabled person's key never authenticates");
        let response = AuthRejection::for_path(rejection, "/v1/chat/completions").into_response();
        assert_eq!(response.status(), axum::http::StatusCode::FORBIDDEN);
        assert_eq!(
            response
                .headers()
                .get("x-ellmgate-error-code")
                .and_then(|value| value.to_str().ok()),
            Some("user_disabled")
        );
    }

    #[tokio::test]
    async fn any_other_refusal_stays_unauthenticated() {
        let rejection = validate_integration_token_with("igk_test", |_| async {
            Err(GatewayError::Forbidden(
                crate::error::ForbiddenReason::TenantDisabled,
            ))
        })
        .await
        .expect_err("a refused key never authenticates");
        assert!(matches!(rejection, GatewayError::Unauthenticated));
    }

    #[tokio::test]
    async fn an_unreachable_console_is_a_503_not_a_refused_key() {
        let rejection = validate_integration_token_with("igk_test", |_| async {
            Err(GatewayError::AdminConsoleUnavailable)
        })
        .await
        .expect_err("an unvalidated key never authenticates");
        assert!(matches!(rejection, GatewayError::AdminConsoleUnavailable));
        let response = AuthRejection::for_path(rejection, "/v1/chat/completions").into_response();
        assert_eq!(
            response.status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        assert!(
            response
                .headers()
                .contains_key(axum::http::header::RETRY_AFTER)
        );
        assert!(
            !response
                .headers()
                .contains_key(axum::http::header::WWW_AUTHENTICATE)
        );
        let other = validate_integration_token_with("igk_test", |_| async {
            Err(GatewayError::Internal(anyhow::anyhow!("parse")))
        })
        .await
        .expect_err("an unreadable reply never authenticates");
        assert!(matches!(other, GatewayError::Unauthenticated));
    }

    #[derive(Clone)]
    struct RouteAuthAdmin;

    impl RouteAuthAdmin {
        async fn validate(&self, hash: String) -> Result<ValidatedIntegrationKey, GatewayError> {
            if hash == hash_integration_token("igk_active") {
                return Ok(validated_key("active", &["model-a"]));
            }
            if hash == hash_integration_token("igk_malformed") {
                let mut malformed = validated_key("malformed", &["model-a"]);
                malformed.tenant_id = "foreign-or-malformed".to_string();
                return Ok(malformed);
            }
            Err(GatewayError::Unauthenticated)
        }
    }

    async fn route_auth_proof(
        State(admin): State<RouteAuthAdmin>,
        request: AxumRequest,
    ) -> Response {
        let (parts, _) = request.into_parts();
        let token = match access_token(&parts) {
            Ok(presented) => presented.token.to_string(),
            Err(rejection) => return rejection.into_response(),
        };
        match authenticate_integration_token_with(&token, |hash| admin.validate(hash)).await {
            Ok(auth) if parts.uri.path() == "/v1/models" => {
                axum::Json(json!({ "data": auth.allowed_model_ids() })).into_response()
            }
            Ok(_) => StatusCode::OK.into_response(),
            Err(error) => AuthRejection::for_path(error, parts.uri.path()).into_response(),
        }
    }

    fn route_auth_proof_app() -> Router {
        Router::new()
            .route("/v1/models", get(route_auth_proof))
            .route("/v1/chat/completions", post(route_auth_proof))
            .route("/v1/responses", post(route_auth_proof))
            .route("/v1/embeddings", post(route_auth_proof))
            .with_state(RouteAuthAdmin)
    }

    #[tokio::test]
    async fn integration_route_auth_allows_model_discovery_and_supported_inference_paths() {
        for (method, path) in [
            ("GET", "/v1/models"),
            ("POST", "/v1/chat/completions"),
            ("POST", "/v1/responses"),
            ("POST", "/v1/embeddings"),
        ] {
            let response = route_auth_proof_app()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header("authorization", "Bearer igk_active")
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(response.status(), StatusCode::OK, "{path}");
            if path == "/v1/models" {
                let body = to_bytes(response.into_body(), usize::MAX)
                    .await
                    .expect("models body");
                let json: serde_json::Value = serde_json::from_slice(&body).expect("models json");
                assert_eq!(json["data"], json!(["model-a"]));
            }
        }
    }

    #[tokio::test]
    async fn revoked_expired_and_malformed_credentials_are_denied_before_supported_routes() {
        for token in ["igk_revoked", "igk_expired", "igk_malformed"] {
            for (method, path) in [
                ("GET", "/v1/models"),
                ("POST", "/v1/chat/completions"),
                ("POST", "/v1/responses"),
                ("POST", "/v1/embeddings"),
            ] {
                let response = route_auth_proof_app()
                    .oneshot(
                        Request::builder()
                            .method(method)
                            .uri(path)
                            .header("authorization", format!("Bearer {token}"))
                            .body(Body::empty())
                            .expect("request"),
                    )
                    .await
                    .expect("response");
                assert_eq!(
                    response.status(),
                    StatusCode::UNAUTHORIZED,
                    "{token} {path}"
                );
            }
        }
    }
}
