use axum::http::{StatusCode, header};

use super::{Dependency, draining, feed_not_ready, readiness_detail, unavailable};
use crate::lifecycle::Lifecycle;
use crate::revocation_feed::readiness::{FIRST_SYNC_GRACE_SECONDS, FeedReadinessGate};
use crate::revocation_feed::store::RevocationStore;

const STARTED: u64 = 1_800_000_000;

type TestResult = Result<(), Box<dyn std::error::Error>>;

async fn body_json(
    response: axum::response::Response,
) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    let body = axum::body::to_bytes(response.into_body(), 1024).await?;
    Ok(serde_json::from_slice(&body)?)
}

fn unreachable_db() -> Result<crate::db::Db, Box<dyn std::error::Error>> {
    Ok(crate::db::Db::connect_lazy_for_tests(
        "postgres://unused@127.0.0.1:1/unused_test",
    )?)
}

async fn assert_unavailable(response: axum::response::Response, dependency: &str) -> TestResult {
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()),
        Some("5")
    );
    assert_eq!(
        body_json(response).await?,
        serde_json::json!({ "status": "unavailable", "dependency": dependency })
    );
    Ok(())
}

#[test]
fn a_serving_gateway_reports_no_drain() {
    assert!(draining(&Lifecycle::new()).is_none());
}

#[test]
fn a_draining_gateway_names_the_drain() {
    let lifecycle = Lifecycle::new();
    lifecycle.begin_draining();
    assert_eq!(draining(&lifecycle), Some(Dependency::Draining));
}

#[tokio::test]
async fn an_unavailable_answer_names_only_the_dependency_and_asks_for_a_retry() -> TestResult {
    for (dependency, name) in [
        (Dependency::Draining, "draining"),
        (Dependency::RevocationFeed, "revocation_feed"),
        (Dependency::Database, "database"),
        (Dependency::Identity, "identity"),
    ] {
        assert_unavailable(unavailable(dependency), name).await?;
    }
    Ok(())
}

#[tokio::test]
async fn the_readiness_handler_answers_503_while_draining() -> TestResult {
    let lifecycle = Lifecycle::new();
    lifecycle.begin_draining();

    let response = super::ready(
        axum::extract::State(unreachable_db()?),
        axum::extract::State(crate::auth::JwtVerifier::managed()?),
        axum::extract::State(lifecycle),
        axum::extract::State(FeedReadinessGate::not_consumed()),
    )
    .await;

    assert_unavailable(response, "draining").await
}

#[test]
fn readiness_is_withheld_until_the_first_verified_feed_sync() {
    let store = RevocationStore::new();
    let gate = FeedReadinessGate::awaiting_first_sync(store.clone(), STARTED);

    assert_eq!(
        feed_not_ready(&gate, STARTED + 5),
        Some(Dependency::RevocationFeed)
    );

    store.mark_synced(STARTED + 6);
    assert!(feed_not_ready(&gate, STARTED + 6).is_none());
    assert!(feed_not_ready(&gate, STARTED + 6 + 3600).is_none());
}

#[tokio::test]
async fn the_readiness_handler_answers_503_before_the_first_feed_sync() -> TestResult {
    let gate =
        FeedReadinessGate::awaiting_first_sync(RevocationStore::new(), crate::clock::unix_now());

    let response = super::ready(
        axum::extract::State(unreachable_db()?),
        axum::extract::State(crate::auth::JwtVerifier::managed()?),
        axum::extract::State(Lifecycle::new()),
        axum::extract::State(gate),
    )
    .await;

    assert_unavailable(response, "revocation_feed").await
}

#[tokio::test]
async fn an_unreachable_database_is_named_as_the_database() -> TestResult {
    let response = super::ready(
        axum::extract::State(unreachable_db()?),
        axum::extract::State(crate::auth::JwtVerifier::managed()?),
        axum::extract::State(Lifecycle::new()),
        axum::extract::State(FeedReadinessGate::not_consumed()),
    )
    .await;

    assert_unavailable(response, "database").await
}

#[test]
fn static_and_unsigned_trust_never_wait_for_the_feed() {
    let gate = FeedReadinessGate::not_consumed();
    assert!(feed_not_ready(&gate, STARTED).is_none());
}

#[test]
fn a_console_outage_at_boot_withholds_readiness_only_for_the_grace_period() {
    let gate = FeedReadinessGate::awaiting_first_sync(RevocationStore::new(), STARTED);
    assert!(feed_not_ready(&gate, STARTED + FIRST_SYNC_GRACE_SECONDS - 1).is_some());
    assert!(feed_not_ready(&gate, STARTED + FIRST_SYNC_GRACE_SECONDS).is_none());
}

#[tokio::test]
async fn liveness_answers_only_ok() -> TestResult {
    let response = axum::response::IntoResponse::into_response(super::health().await);
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        body_json(response).await?,
        serde_json::json!({ "status": "ok" })
    );
    Ok(())
}

#[test]
fn the_trust_detail_is_published_as_metrics_not_readiness() -> TestResult {
    let store = RevocationStore::new();
    let gate = FeedReadinessGate::awaiting_first_sync(store.clone(), STARTED);
    store.mark_synced(STARTED + 1);
    let verifier = crate::auth::JwtVerifier::managed()?;

    let text = readiness_detail(&verifier, &gate, STARTED + 2);

    assert!(
        text.contains("# TYPE gateway_token_trust_loaded gauge\ngateway_token_trust_loaded 0\n")
    );
    assert!(
        text.contains(
            "# TYPE gateway_token_trust_complete gauge\ngateway_token_trust_complete 0\n"
        )
    );
    assert!(text.contains("# TYPE gateway_token_trust_confirmed_age_seconds gauge\n"));
    assert!(text.contains("gateway_revocation_feed_state{state=\"synced\"} 1\n"));
    assert!(text.contains("gateway_revocation_feed_state{state=\"awaiting_first_sync\"} 0\n"));
    Ok(())
}

#[test]
fn the_health_router_serves_only_the_probes() {
    let source = include_str!("mod.rs");
    let body = source
        .split("pub fn health_router()")
        .nth(1)
        .and_then(|rest| rest.split("\n}\n").next())
        .unwrap_or_default();
    assert!(body.contains("\"/health\""));
    assert!(body.contains("\"/ready\""));
    assert!(!body.contains("/metrics"));
    assert!(!body.contains("healthz") && !body.contains("readyz"));
}
