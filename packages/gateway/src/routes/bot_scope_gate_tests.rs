use axum::Extension;
use axum::Router;
use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, StatusCode};
use axum::middleware::{Next, from_fn};
use axum::response::IntoResponse;
use axum::routing::get;
use tower::ServiceExt;

use super::enforce_bot_scope_with;
use crate::auth_context::AuthContext;
use crate::extensions::BotDelegation;
use crate::ids::{TenantId, UserId};
use crate::test_support::delegation::{ListedRoutes, client_claims, delegated_user, delegation};

const SESSION_ROUTES: &dyn BotDelegation = &ListedRoutes {
    routes: &[
        ("GET", "/api/v1/sessions"),
        ("GET", "/api/v1/sessions/{session_id}"),
    ],
    tools: &[],
};

fn bot_context(admitted: bool) -> AuthContext {
    let granted = admitted.then(|| delegation(&[], &[])).flatten();
    AuthContext::oidc(
        delegated_user(
            TenantId::new(uuid::Uuid::nil()),
            UserId::new(uuid::Uuid::nil()),
            granted,
        )
        .unwrap_or_else(|| panic!("delegated user fixture")),
    )
}

fn person_context() -> AuthContext {
    let claims = client_claims(uuid::Uuid::nil(), "ellmgate-tui")
        .unwrap_or_else(|| panic!("claims fixture"));
    AuthContext::oidc(crate::auth::AuthedUser::from_resolved(
        &claims,
        TenantId::new(uuid::Uuid::nil()),
        UserId::new(uuid::Uuid::nil()),
        None,
    ))
}

#[derive(Clone, Copy)]
struct Gate(Option<&'static dyn BotDelegation>);

fn app(gate: Gate, context: AuthContext) -> Router {
    Router::new()
        .route(
            "/api/v1/sessions",
            get(|| async { "ok" }).delete(|| async { "ok" }),
        )
        .route("/api/v1/sessions/{session_id}", get(|| async { "ok" }))
        .route("/api/v1/folders", get(|| async { "ok" }))
        .route_layer(from_fn(move |request: Request, next: Next| async move {
            let Some(authed) = request.extensions().get::<AuthContext>().cloned() else {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            };
            match enforce_bot_scope_with(gate.0, &authed, &request) {
                Ok(()) => next.run(request).await,
                Err(error) => error.into_response(),
            }
        }))
        .layer(Extension(context))
}

async fn status_with(gate: Gate, context: AuthContext, method: Method, uri: &str) -> StatusCode {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .unwrap_or_else(|error| panic!("{error}"));
    app(gate, context)
        .oneshot(request)
        .await
        .unwrap_or_else(|error| match error {})
        .status()
}

async fn status(bot: bool, method: Method, uri: &str) -> StatusCode {
    let context = if bot {
        bot_context(true)
    } else {
        person_context()
    };
    status_with(Gate(Some(SESSION_ROUTES)), context, method, uri).await
}

#[tokio::test]
async fn the_gate_matches_the_route_template_not_the_raw_path() {
    let bot = true;
    assert_eq!(
        status(bot, Method::GET, "/api/v1/sessions").await,
        StatusCode::OK
    );
    assert_eq!(
        status(
            bot,
            Method::GET,
            "/api/v1/sessions/0198c2b4-0000-7000-8000-000000000001"
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        status(bot, Method::DELETE, "/api/v1/sessions").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        status(bot, Method::GET, "/api/v1/folders").await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn ordinary_clients_are_not_affected() {
    assert_eq!(
        status(false, Method::DELETE, "/api/v1/sessions").await,
        StatusCode::OK
    );
    assert_eq!(
        status(false, Method::GET, "/api/v1/folders").await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_community_gateway_refuses_every_delegated_request() {
    for (method, uri) in [
        (Method::GET, "/api/v1/sessions"),
        (Method::GET, "/api/v1/folders"),
    ] {
        assert_eq!(
            status_with(Gate(None), bot_context(true), method.clone(), uri).await,
            StatusCode::FORBIDDEN,
            "{uri}"
        );
        assert_eq!(
            status_with(Gate(None), person_context(), method, uri).await,
            StatusCode::OK,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn a_bot_client_without_an_admitted_delegation_is_refused() {
    assert_eq!(
        status_with(
            Gate(Some(SESSION_ROUTES)),
            bot_context(false),
            Method::GET,
            "/api/v1/sessions"
        )
        .await,
        StatusCode::FORBIDDEN
    );
}

#[test]
fn mcp_inventory_and_calls_recheck_the_credential_mode_for_bots() {
    let body = include_str!("mcp.rs")
        .split("async fn governed_registry(")
        .nth(1)
        .unwrap_or_else(|| panic!("governed registry"));
    let resolve = body
        .find(".resolve_mcp_servers(")
        .unwrap_or_else(|| panic!("resolve"));
    let recheck = body
        .find("crate::delegation_scope::shared_credentials_only(authed.delegation(), &resolved)")
        .unwrap_or_else(|| panic!("recheck"));
    let credentials = body
        .find("resolve_principal_credentials(")
        .unwrap_or_else(|| panic!("credentials"));
    assert!(resolve < recheck && recheck < credentials);
}
