use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use gateway_core::error::{BEARER_CHALLENGE, DEPENDENCY_RETRY_AFTER_SECONDS};
use tower::ServiceExt;

use super::envelope_errors;

async fn bare(status: StatusCode) -> Response {
    (status, "proxy said no").into_response()
}

fn app() -> Router {
    Router::new()
        .route("/api/v1/sessions", get(|| bare(StatusCode::UNAUTHORIZED)))
        .route("/v1/models", get(|| bare(StatusCode::UNAUTHORIZED)))
        .route(
            "/api/v1/folders",
            get(|| bare(StatusCode::TOO_MANY_REQUESTS)),
        )
        .route(
            "/v1/embeddings",
            get(|| bare(StatusCode::SERVICE_UNAVAILABLE)),
        )
        .route(
            "/api/v1/skills",
            get(|| async {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [(header::RETRY_AFTER, "30")],
                    "busy",
                )
                    .into_response()
            }),
        )
        .layer(axum::middleware::from_fn(envelope_errors))
}

async fn headers_of(path: &str) -> (StatusCode, HeaderMap) {
    let request = axum::http::Request::get(path)
        .body(Body::empty())
        .unwrap_or_default();
    let response = app()
        .oneshot(request)
        .await
        .unwrap_or_else(|error| match error {});
    (response.status(), response.headers().clone())
}

fn text(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

#[tokio::test]
async fn a_bare_401_from_any_layer_gains_a_bearer_challenge_on_both_families() {
    for path in ["/api/v1/sessions", "/v1/models"] {
        let (status, headers) = headers_of(path).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            text(&headers, header::WWW_AUTHENTICATE),
            Some(BEARER_CHALLENGE)
        );
    }
}

#[tokio::test]
async fn a_bare_429_or_503_gains_retry_after_and_an_existing_one_is_kept() {
    let default = DEPENDENCY_RETRY_AFTER_SECONDS.to_string();
    for path in ["/api/v1/folders", "/v1/embeddings"] {
        let (_, headers) = headers_of(path).await;
        assert_eq!(text(&headers, header::RETRY_AFTER), Some(default.as_str()));
    }
    let (_, kept) = headers_of("/api/v1/skills").await;
    assert_eq!(text(&kept, header::RETRY_AFTER), Some("30"));
}
