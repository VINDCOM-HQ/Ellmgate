use std::time::Duration;

use axum::http::{StatusCode, header};
use axum::response::IntoResponse;

use super::error::TrustSyncError;
use super::jwks_cache::JwksCache;
use super::source::{HttpTrustedIssuerSource, TrustVerification, TrustedIssuerSource};
use super::sync::requested_wait;
use crate::error::GatewayError;

async fn refusing(status: StatusCode, retry_after: &'static str) -> String {
    let app = axum::Router::new().fallback(move || async move {
        (status, [(header::RETRY_AFTER, retry_after)]).into_response()
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{address}")
}

#[tokio::test]
async fn the_console_source_reports_the_retry_after_it_was_given() {
    let base = refusing(StatusCode::TOO_MANY_REQUESTS, "90").await;
    let source = HttpTrustedIssuerSource::new(
        &format!("{base}/"),
        secrecy::SecretString::from("service-token-value"),
        TrustVerification::Unsigned,
    )
    .expect("source");
    match source.fetch().await {
        Err(TrustSyncError::RetryAfter(wait)) => assert_eq!(wait, Duration::from_secs(90)),
        other => panic!("expected a retry-after refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn the_console_source_names_the_gateway_and_sends_a_request_id() {
    let seen: std::sync::Arc<std::sync::Mutex<Vec<axum::http::HeaderMap>>> =
        std::sync::Arc::default();
    let recorder = std::sync::Arc::clone(&seen);
    let app = axum::Router::new().fallback(move |headers: axum::http::HeaderMap| {
        let recorder = std::sync::Arc::clone(&recorder);
        async move {
            if let Ok(mut seen) = recorder.lock() {
                seen.push(headers);
            }
            (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "5")]).into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let source = HttpTrustedIssuerSource::new(
        &format!("http://{address}/"),
        secrecy::SecretString::from("service-token-value"),
        TrustVerification::Unsigned,
    )
    .expect("source");
    let _ = source.fetch().await;
    let seen = seen.lock().expect("headers");
    let headers = seen.first().expect("one request");
    let client = headers
        .get(ellmgate_engine_api::version::CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(client.starts_with("gateway/"), "{client}");
    let request_id = headers
        .get(ellmgate_engine_api::request_id::REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(
        ellmgate_engine_api::request_id::is_uuid_v7(request_id),
        "{request_id}"
    );
}

#[test]
fn a_sync_retry_waits_for_the_requested_time_capped_at_one_hour() {
    assert_eq!(
        requested_wait(Duration::from_secs(90)),
        Duration::from_secs(90)
    );
    assert_eq!(
        requested_wait(Duration::from_secs(86_400)),
        crate::retry_after::MAX_RETRY_AFTER
    );
}

#[tokio::test]
async fn identity_provider_keys_are_not_fetched_again_before_their_retry_after() {
    let base = refusing(StatusCode::SERVICE_UNAVAILABLE, "120").await;
    let cache = JwksCache::direct(format!("{base}/keys"));
    let http = reqwest::Client::new();
    assert!(matches!(
        cache.find(&http, "kid-1").await,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
    let waiting = cache.waiting_for().await.expect("asked to wait");
    assert!(waiting > Duration::from_secs(110) && waiting <= Duration::from_secs(120));
}

#[tokio::test]
async fn oidc_discovery_reports_the_retry_after_it_was_given() {
    let base = refusing(StatusCode::TOO_MANY_REQUESTS, "45").await;
    let discovery_url = format!("{base}/.well-known/openid-configuration");
    match super::discovery::resolve(&reqwest::Client::new(), &discovery_url).await {
        Err(TrustSyncError::RetryAfter(wait)) => assert_eq!(wait, Duration::from_secs(45)),
        other => panic!("expected a retry-after refusal, got {other:?}"),
    }
}
