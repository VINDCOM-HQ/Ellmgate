use anyhow::Context as _;
use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::post;
use ellmgate_gateway::admin::WebAccessEnforcement;
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::auth_context::AuthContext;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway_api::client_events::MAX_CLIENT_EVENTS_BODY_BYTES;
use serde_json::{Value, json};
use uuid::Uuid;

mod web_support;

use web_support::{Harness, WebPolicyAdmin, app_state, blocklist_policy, harness};

const CLIENT_EVENTS: &str = "/api/v1/client-events";

fn event(code: &str) -> Value {
    json!({
        "code": code,
        "route": "/",
        "clientVersion": "0.1.0",
        "occurredAt": chrono::Utc::now().to_rfc3339(),
    })
}

fn batch(count: usize) -> String {
    let events: Vec<Value> = (0..count).map(|_| event("fetch_failed")).collect();
    json!({ "events": events }).to_string()
}

#[derive(Clone)]
struct SignedIn(AuthContext);

async fn as_signed_in(
    axum::extract::State(signed_in): axum::extract::State<SignedIn>,
    mut request: Request,
    next: Next,
) -> Response {
    request.extensions_mut().insert(signed_in.0);
    next.run(request).await
}

async fn signed_in_app() -> anyhow::Result<Harness> {
    let admin = WebPolicyAdmin::new();
    let state = app_state(admin.clone()).await?;
    let user = AuthedUser::for_test(TenantId::new(Uuid::now_v7()), UserId::new(Uuid::now_v7()));
    let signed_in = SignedIn(AuthContext::oidc(user));
    let route = post(ellmgate_gateway::routes::client_events::post_events)
        .layer(DefaultBodyLimit::max(MAX_CLIENT_EVENTS_BODY_BYTES));
    let app = Router::new()
        .route(CLIENT_EVENTS, route)
        .route_layer(middleware::from_fn_with_state(signed_in, as_signed_in))
        .with_state(state)
        .layer(middleware::from_fn(
            ellmgate_gateway::error_envelope::envelope_errors,
        ));
    Ok(Harness { app, admin })
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_anonymous_report_is_refused() {
    let harness = harness().await.expect("harness");
    let reply = harness
        .post(CLIENT_EVENTS, None, &batch(1))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_integration_key_cannot_report_client_events() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let reply = harness
        .post(CLIENT_EVENTS, Some(&caller.token), &batch(1))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    assert!(harness.admin.events_for(caller.tenant).is_empty());
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_signed_in_user_reports_a_batch_and_gets_the_count_back() {
    let harness = signed_in_app().await.expect("app");
    let reply = harness
        .post(CLIENT_EVENTS, None, &batch(2))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::ACCEPTED);
    assert_eq!(reply.body["data"]["accepted"], 2);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_malformed_report_is_refused_in_the_house_shape() {
    let harness = signed_in_app().await.expect("app");
    let body = json!({ "events": [{ "code": "fetch_failed", "message": "ada@corp.example" }] });
    let reply = harness
        .post(CLIENT_EVENTS, None, &body.to_string())
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    assert_eq!(reply.error_code(), Some("invalid_request"));
    assert!(!reply.body.to_string().contains("ada@corp.example"));
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_oversized_report_is_refused_before_it_is_read() {
    let harness = signed_in_app().await.expect("app");
    let padded = format!("{}{}", " ".repeat(MAX_CLIENT_EVENTS_BODY_BYTES), batch(1));
    let reply = harness
        .send(
            axum::http::Request::builder()
                .method("POST")
                .uri(CLIENT_EVENTS)
                .header("content-type", "application/json")
                .body(Body::from(padded))
                .context("request")
                .expect("request"),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(reply.error_code(), Some("payload_too_large"));
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_user_over_the_report_budget_is_refused_with_the_standard_refusal() {
    let harness = signed_in_app().await.expect("app");
    for _ in 0..3 {
        let reply = harness
            .post(CLIENT_EVENTS, None, &batch(20))
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::ACCEPTED);
    }
    let reply = harness
        .post(CLIENT_EVENTS, None, &batch(1))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(reply.error_code(), Some("rate_limited"));
    assert!(reply.headers.get("retry-after").is_some());

    let requests = signed_in_app().await.expect("app");
    for _ in 0..12 {
        let reply = requests
            .post(CLIENT_EVENTS, None, &batch(1))
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::ACCEPTED);
    }
    let reply = requests
        .post(CLIENT_EVENTS, None, &batch(1))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(reply.error_code(), Some("rate_limited"));
}
