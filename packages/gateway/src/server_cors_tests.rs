use super::build_cors;
use axum::{Router, http::Request, routing::get};
use tower::ServiceExt;

const CODE_HEADER: &str = "x-ellmgate-error-code";

async fn expose_header_value(origins: &[String]) -> Option<String> {
    let app = Router::new()
        .route("/v1/probe", get(|| async { "ok" }))
        .layer(build_cors(origins));
    let response = app
        .oneshot(
            Request::builder()
                .uri("/v1/probe")
                .header("origin", "https://webui.example.com")
                .body(axum::body::Body::empty())
                .expect("the probe request is well formed"),
        )
        .await
        .expect("the router answers the probe");
    response
        .headers()
        .get("access-control-expose-headers")
        .map(|value| {
            value
                .to_str()
                .expect("an exposed-header list is ascii")
                .to_ascii_lowercase()
        })
}

#[tokio::test]
async fn a_browser_on_another_origin_can_read_the_error_code_header() {
    let origins = vec!["https://webui.example.com".to_string()];
    let exposed = expose_header_value(&origins)
        .await
        .unwrap_or_else(|| panic!("the gateway must expose {CODE_HEADER} to browser clients"));
    assert!(
        exposed.contains(CODE_HEADER),
        "a cross-origin browser can only read safelisted response headers, so without \
         {CODE_HEADER} in access-control-expose-headers every browser refusal collapses to its \
         status; exposed: {exposed:?}"
    );
    assert!(exposed.contains("x-request-id"), "exposed: {exposed:?}");
}

#[tokio::test]
async fn a_deployment_with_no_configured_origins_is_unchanged() {
    assert_eq!(
        expose_header_value(&[]).await,
        None,
        "same-origin deployments configure no origins and must not gain cors headers"
    );
}

#[tokio::test]
async fn a_browser_may_send_an_idempotency_key_when_it_creates_a_session() {
    let origins = vec!["http://localhost:4455".to_string()];
    let app = Router::new()
        .route("/api/v1/sessions", get(|| async { "ok" }))
        .layer(build_cors(&origins));
    let response = app
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/v1/sessions")
                .header("origin", "http://localhost:4455")
                .header("access-control-request-method", "POST")
                .header(
                    "access-control-request-headers",
                    "authorization,content-type,idempotency-key",
                )
                .body(axum::body::Body::empty())
                .expect("the preflight request is well formed"),
        )
        .await
        .expect("the router answers the preflight");
    let allowed = response
        .headers()
        .get("access-control-allow-headers")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    assert!(
        allowed.contains(crate::usage_delivery::IDEMPOTENCY_KEY_HEADER),
        "the WebUI sends {} when it creates a session, so a preflight that does not allow it              blocks every new chat; allowed: {allowed:?}",
        crate::usage_delivery::IDEMPOTENCY_KEY_HEADER
    );
}

#[tokio::test]
async fn a_browser_can_preflight_put_for_session_memory_consent() {
    let origins = vec!["http://localhost:4455".to_string()];
    let app = Router::new()
        .route(
            "/api/v1/sessions/{session_id}/memory-consent",
            get(|| async { "ok" }),
        )
        .layer(build_cors(&origins));
    let response = app
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/v1/sessions/00000000-0000-4000-8000-000000000001/memory-consent")
                .header("origin", "http://localhost:4455")
                .header("access-control-request-method", "PUT")
                .header(
                    "access-control-request-headers",
                    "authorization,content-type,x-ellmgate-device-proof",
                )
                .body(axum::body::Body::empty())
                .expect("the preflight request is well formed"),
        )
        .await
        .expect("the router answers the preflight");
    assert_eq!(
        response.status(),
        axum::http::StatusCode::OK,
        "a CORS preflight must succeed before the browser will send PUT"
    );
    let origin = response
        .headers()
        .get("access-control-allow-origin")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert_eq!(
        origin, "http://localhost:4455",
        "preflight must echo the configured WebUI origin; got {origin:?}"
    );
    let methods = response
        .headers()
        .get("access-control-allow-methods")
        .map(|value| {
            value
                .to_str()
                .expect("an allow-methods list is ascii")
                .to_ascii_uppercase()
        })
        .unwrap_or_default();
    assert!(
        methods.split(',').any(|method| method.trim() == "PUT"),
        "WebUI PUT /api/v1/sessions/{{id}}/memory-consent is a cross-origin mutation; preflight must allow PUT; got {methods:?}"
    );
}

#[tokio::test]
async fn a_webui_preflight_may_carry_the_client_type_header() {
    let origins = vec!["http://localhost:4455".to_string()];
    let app = Router::new()
        .route("/api/v1/chat", get(|| async { "ok" }))
        .layer(build_cors(&origins));
    let response = app
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/v1/chat")
                .header("origin", "http://localhost:4455")
                .header("access-control-request-method", "POST")
                .header(
                    "access-control-request-headers",
                    "authorization,content-type,x-ellmgate-device-proof,x-ellmgate-client,x-request-id",
                )
                .body(axum::body::Body::empty())
                .expect("the preflight request is well formed"),
        )
        .await
        .expect("the router answers the preflight");
    assert_eq!(response.status(), axum::http::StatusCode::OK);
    let allowed = response
        .headers()
        .get("access-control-allow-headers")
        .map(|value| {
            value
                .to_str()
                .expect("an allow-headers list is ascii")
                .to_ascii_lowercase()
        })
        .unwrap_or_default();
    for refused in ["x-ellmgate-client-type", "dpop"] {
        assert!(
            !allowed.split(',').any(|name| name.trim() == refused),
            "the WebUI never sends {refused}; got {allowed:?}"
        );
    }
    for name in [
        "x-ellmgate-client",
        "x-request-id",
        "x-ellmgate-device-proof",
    ] {
        assert!(
            allowed.split(',').any(|allowed| allowed.trim() == name),
            "the WebUI sends {name} on every gateway call; got {allowed:?}"
        );
    }
}

#[tokio::test]
async fn validated_origins_build_a_layer_that_answers_each_listed_origin() {
    let origins = crate::config::parse_cors_allowed_origins(
        Some("http://localhost:4455, https://WebUI.Example.com/"),
        true,
    )
    .expect("the origins are valid");
    let exposed = expose_header_value(&origins).await;
    assert!(exposed.is_some_and(|value| value.contains(CODE_HEADER)));
}

#[tokio::test]
async fn a_webui_preflight_for_client_events_passes() {
    let origins = vec!["http://localhost:4455".to_string()];
    let app = Router::new()
        .route(
            "/api/v1/client-events",
            axum::routing::post(|| async { "ok" }),
        )
        .layer(build_cors(&origins));
    let response = app
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/v1/client-events")
                .header("origin", "http://localhost:4455")
                .header("access-control-request-method", "POST")
                .header(
                    "access-control-request-headers",
                    "authorization,content-type,x-ellmgate-device-proof,x-ellmgate-client,x-request-id",
                )
                .body(axum::body::Body::empty())
                .expect("the preflight request is well formed"),
        )
        .await
        .expect("the router answers the preflight");
    assert_eq!(response.status(), axum::http::StatusCode::OK);
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    assert_eq!(
        header("access-control-allow-origin"),
        "http://localhost:4455"
    );
    assert!(
        header("access-control-allow-methods")
            .split(',')
            .any(|method| method.trim() == "post"),
        "the WebUI reports client events with POST"
    );
    let allowed = header("access-control-allow-headers");
    for name in [
        "authorization",
        "content-type",
        "x-ellmgate-device-proof",
        "x-ellmgate-client",
        "x-request-id",
    ] {
        assert!(
            allowed.split(',').any(|allowed| allowed.trim() == name),
            "the WebUI sends {name} with a client event report; got {allowed:?}"
        );
    }
}
