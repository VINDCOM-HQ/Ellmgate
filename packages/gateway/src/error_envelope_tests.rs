use super::*;
use axum::Router;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use tower::ServiceExt;

#[derive(serde::Deserialize)]
struct Payload {
    #[serde(rename = "name")]
    _name: String,
}

async fn typed(axum::Json(_): axum::Json<Payload>) -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn plain_unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(header::WWW_AUTHENTICATE, "Bearer")],
        "nope: /srv/secret",
    )
        .into_response()
}

async fn coded() -> Response {
    gateway_core::error::GatewayError::NotFound.into_response()
}

async fn coded_openai_on_a_house_route() -> Response {
    gateway_core::error::GatewayError::NotSupported.into_response_for(ErrorFamily::OpenAi)
}

async fn coded_house_on_an_openai_route() -> Response {
    gateway_core::error::GatewayError::ServiceUnavailable.into_response_for(ErrorFamily::House)
}

async fn coded_content_policy() -> Response {
    gateway_core::error::GatewayError::Forbidden(
        gateway_core::error::ForbiddenReason::ContentPolicy,
    )
    .into_response()
}

fn app() -> Router {
    Router::new()
        .route("/api/v1/sessions", post(typed))
        .route("/v1/chat/completions", post(typed))
        .route("/admin/web/health", get(plain_unauthorized))
        .route("/api/v1/folders", get(coded))
        .route("/api/v1/skills", get(coded_openai_on_a_house_route))
        .route("/v1/embeddings", post(coded_house_on_an_openai_route))
        .route("/health", get(plain_unauthorized))
        .route("/api/v1/content-policy", get(coded_content_policy))
        .fallback(|| async { (StatusCode::NOT_FOUND, "not found").into_response() })
        .layer(axum::middleware::from_fn(envelope_errors))
}

async fn send(request: axum::http::Request<Body>) -> (StatusCode, HeaderMap, Value) {
    let response = app().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, headers, body)
}

fn json_post(path: &str, body: &'static str) -> axum::http::Request<Body> {
    axum::http::Request::post(path)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap()
}

#[test]
fn route_families_follow_the_path_only() {
    let openai = Some(ErrorFamily::OpenAi);
    let house = Some(ErrorFamily::House);
    assert_eq!(envelope_family("/v1/chat/completions"), openai);
    assert_eq!(envelope_family("/v1/models/openai/gpt-5"), openai);
    assert_eq!(envelope_family("/v1/images/generations"), openai);
    assert_eq!(envelope_family("/v1/sessions"), openai);
    assert_eq!(envelope_family("/v1/modelsx"), openai);
    assert_eq!(envelope_family("/v1x"), house);
    assert_eq!(envelope_family("/api/v1/chat"), house);
    assert_eq!(envelope_family("/api/v1/sessions/abc"), house);
    assert_eq!(
        envelope_family("/internal/v1/console/web-search/health"),
        house
    );
    assert_eq!(envelope_family("/health"), None);
    assert_eq!(envelope_family("/ready"), None);
    assert_eq!(envelope_family("/metrics"), house);
    assert_eq!(envelope_family("/healthy"), house);
    assert_eq!(envelope_family("/mcp/oauth/callback"), None);
    assert_eq!(
        envelope_family("/mcp/oauth/launch/0190a6f4-0000-7000-8000-000000000000"),
        None
    );
    assert_eq!(envelope_family("/mcp/oauth/elsewhere"), house);
    assert_eq!(envelope_family("/mcp/oauth/callbackx"), house);
}

#[tokio::test]
async fn a_native_json_extractor_rejection_answers_the_house_envelope() {
    let (status, headers, body) = send(json_post("/api/v1/sessions", "{not json")).await;
    assert!(status.is_client_error());
    let code = headers
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap();
    assert_eq!(body["error"]["code"], code);
    assert_eq!(body["error"]["status"], status.as_u16());
    assert!(ErrorResponse::decode(body.to_string().as_bytes()).is_some());
}

#[tokio::test]
async fn a_missing_content_type_answers_415_in_the_house_envelope() {
    let request = axum::http::Request::post("/api/v1/sessions")
        .body(Body::from("{\"name\":\"a\"}"))
        .unwrap();
    let (status, _, body) = send(request).await;
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(body["error"]["code"], "unsupported_media_type");
}

#[tokio::test]
async fn an_openai_json_rejection_answers_the_openai_envelope() {
    let (status, headers, body) = send(json_post("/v1/chat/completions", "{not json")).await;
    assert!(status.is_client_error());
    assert_eq!(
        headers
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        body["error"]["code"].as_str()
    );
    assert_eq!(body["error"]["type"], "invalid_request_error");
    assert!(body["error"]["message"].is_string());
    assert!(body["error"].get("status").is_none());
}

#[tokio::test]
async fn the_native_fallback_404_is_the_house_envelope() {
    let request = axum::http::Request::get("/api/v1/nothing-here")
        .body(Body::empty())
        .unwrap();
    let (status, _, body) = send(request).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        body,
        serde_json::json!({ "error": { "code": "not_found", "message": "Not found", "status": 404 } })
    );
}

#[tokio::test]
async fn a_plain_text_refusal_is_rewritten_without_its_text_and_keeps_the_challenge() {
    let request = axum::http::Request::get("/admin/web/health")
        .body(Body::empty())
        .unwrap();
    let (status, headers, body) = send(request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"]["code"], "unauthorized");
    assert!(!body.to_string().contains("/srv/secret"));
    assert_eq!(
        headers
            .get(header::WWW_AUTHENTICATE)
            .and_then(|value| value.to_str().ok()),
        Some("Bearer")
    );
}

#[tokio::test]
async fn coded_answers_and_health_probes_pass_through() {
    let coded = axum::http::Request::get("/api/v1/folders")
        .body(Body::empty())
        .unwrap();
    let (_, _, body) = send(coded).await;
    assert_eq!(body["error"]["code"], "not_found");
    let health = axum::http::Request::get("/health")
        .body(Body::empty())
        .unwrap();
    let response = app().oneshot(health).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.headers().get(ERROR_CODE_HEADER).is_none());
}

#[tokio::test]
async fn an_unknown_openai_family_path_answers_the_openai_404() {
    for path in ["/v1/sessions", "/v1/nothing-here"] {
        let request = axum::http::Request::get(path).body(Body::empty()).unwrap();
        let (status, headers, body) = send(request).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(body["error"]["type"], "invalid_request_error", "{path}");
        assert_eq!(body["error"]["code"], "not_found", "{path}");
        assert!(body["error"].get("status").is_none(), "{path}");
        assert_eq!(
            headers
                .get(ERROR_CODE_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some("not_found")
        );
    }
}

#[tokio::test]
async fn an_openai_body_on_a_house_route_is_rewritten_into_the_house_envelope() {
    let request = axum::http::Request::get("/api/v1/skills")
        .body(Body::empty())
        .unwrap();
    let (status, _, body) = send(request).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    let decoded = ErrorResponse::decode(body.to_string().as_bytes()).expect("house envelope");
    assert_eq!(decoded.code(), "not_supported");
    assert_eq!(decoded.status(), 501);
}

#[tokio::test]
async fn a_house_body_on_an_openai_route_is_rewritten_into_the_openai_object() {
    let request = axum::http::Request::post("/v1/embeddings")
        .body(Body::empty())
        .unwrap();
    let (status, _, body) = send(request).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["error"]["code"], "service_unavailable");
    assert_eq!(body["error"]["type"], "api_error");
    assert_eq!(
        body["error"]["message"],
        "service at capacity, retry shortly"
    );
    assert!(body["error"].get("status").is_none());
}

fn issues_of(body: &Value) -> &Value {
    &body["error"]["details"]["issues"]
}

#[tokio::test]
async fn a_body_that_breaks_the_schema_is_400_invalid_request_without_parser_text() {
    let (status, headers, body) = send(json_post("/api/v1/sessions", "{\"name\":12345678}")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        headers
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("invalid_request")
    );
    assert_eq!(body["error"]["code"], "invalid_request");
    assert_eq!(body["error"]["status"], 400);
    assert_eq!(body["error"]["message"], "The request is not valid");
    assert_eq!(issues_of(&body)[0]["path"], "");
    assert!(issues_of(&body)[0]["message"].is_string());
    let text = body.to_string();
    assert!(!text.contains("12345678"), "{text}");
    assert!(!text.contains("invalid type"), "{text}");
    assert!(ErrorResponse::decode(text.as_bytes()).is_some());
}

#[tokio::test]
async fn malformed_json_is_400_invalid_request_with_an_issue() {
    let (status, _, body) = send(json_post("/api/v1/sessions", "{not json")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_request");
    assert_eq!(issues_of(&body)[0]["path"], "");
    assert!(!body.to_string().contains("line 1"));
}

#[tokio::test]
async fn an_openai_schema_violation_is_400_invalid_request_error() {
    let (status, _, body) = send(json_post("/v1/chat/completions", "{\"name\":12345678}")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["type"], "invalid_request_error");
    assert_eq!(body["error"]["code"], "invalid_request");
    assert!(!body.to_string().contains("12345678"));
}

#[tokio::test]
async fn a_coded_422_refusal_keeps_its_status_and_code() {
    let (status, _, body) = send(
        axum::http::Request::get("/api/v1/content-policy")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "content_policy_blocked");
}

#[tokio::test]
async fn an_unsupported_method_is_405_with_allow_in_both_families() {
    for path in ["/api/v1/sessions", "/v1/chat/completions"] {
        let request = axum::http::Request::delete(path)
            .body(Body::empty())
            .unwrap();
        let (status, headers, body) = send(request).await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED, "{path}");
        assert_eq!(body["error"]["code"], "method_not_allowed", "{path}");
        let allow = headers
            .get(header::ALLOW)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        assert!(allow.contains("POST"), "{path}: {allow}");
    }
}

#[tokio::test]
async fn an_unknown_path_under_the_oauth_prefix_is_a_json_404() {
    let request = axum::http::Request::get("/mcp/oauth/elsewhere")
        .body(Body::empty())
        .unwrap();
    let (status, headers, body) = send(request).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
    assert_eq!(
        headers
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok()),
        Some("application/json")
    );
}
