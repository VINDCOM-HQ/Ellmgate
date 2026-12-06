use std::fmt::Write as _;

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::auth::JwtVerifier;
use crate::db::Db;
use crate::lifecycle::Lifecycle;
use crate::revocation_feed::readiness::{FeedReadiness, FeedReadinessGate};

const PROBE_RETRY_AFTER_SECONDS: &str = "5";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Dependency {
    Draining,
    RevocationFeed,
    Database,
    Identity,
}

#[derive(Serialize)]
struct ProbeOk {
    status: &'static str,
}

#[derive(Serialize)]
struct ProbeUnavailable {
    status: &'static str,
    dependency: Dependency,
}

pub async fn health() -> impl IntoResponse {
    Json(ProbeOk { status: "ok" })
}

fn unavailable(dependency: Dependency) -> Response {
    let mut response = (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(ProbeUnavailable {
            status: "unavailable",
            dependency,
        }),
    )
        .into_response();
    response.headers_mut().insert(
        header::RETRY_AFTER,
        HeaderValue::from_static(PROBE_RETRY_AFTER_SECONDS),
    );
    response
}

fn draining(lifecycle: &Lifecycle) -> Option<Dependency> {
    lifecycle.is_draining().then_some(Dependency::Draining)
}

fn feed_not_ready(gate: &FeedReadinessGate, now_seconds: u64) -> Option<Dependency> {
    (!gate.readiness(now_seconds).is_ready()).then_some(Dependency::RevocationFeed)
}

async fn database_unreachable(db: &Db) -> Option<Dependency> {
    sqlx::query("SELECT 1")
        .execute(db.pool())
        .await
        .err()
        .map(|_| Dependency::Database)
}

fn identity_unloaded(verifier: &JwtVerifier) -> Option<Dependency> {
    verifier.trust().is_none().then_some(Dependency::Identity)
}

pub async fn ready(
    State(db): State<Db>,
    State(verifier): State<JwtVerifier>,
    State(lifecycle): State<Lifecycle>,
    State(feed): State<FeedReadinessGate>,
) -> Response {
    let failing =
        match draining(&lifecycle).or_else(|| feed_not_ready(&feed, crate::clock::unix_now())) {
            Some(dependency) => Some(dependency),
            None => database_unreachable(&db)
                .await
                .or_else(|| identity_unloaded(&verifier)),
        };
    match failing {
        Some(dependency) => unavailable(dependency),
        None => Json(ProbeOk { status: "ok" }).into_response(),
    }
}

fn gauge(text: &mut String, name: &str, value: u64) {
    let _ = write!(text, "# TYPE {name} gauge\n{name} {value}\n");
}

fn readiness_detail(verifier: &JwtVerifier, feed: &FeedReadinessGate, now_seconds: u64) -> String {
    let mut text = String::new();
    let trust = verifier.trust();
    gauge(
        &mut text,
        "gateway_token_trust_loaded",
        u64::from(trust.is_some()),
    );
    gauge(
        &mut text,
        "gateway_token_trust_complete",
        u64::from(trust.as_ref().is_some_and(|trust| trust.is_complete())),
    );
    gauge(
        &mut text,
        "gateway_token_trust_confirmed_age_seconds",
        trust
            .as_ref()
            .map_or(0, |trust| trust.since_confirmed().as_secs()),
    );
    let current = feed.readiness(now_seconds);
    text.push_str("# TYPE gateway_revocation_feed_state gauge\n");
    for state in [
        FeedReadiness::NotConsumed,
        FeedReadiness::Synced,
        FeedReadiness::AwaitingFirstSync,
        FeedReadiness::GraceElapsed,
    ] {
        let _ = writeln!(
            text,
            "gateway_revocation_feed_state{{state=\"{}\"}} {}",
            state.label(),
            u64::from(state == current)
        );
    }
    text
}

pub async fn metrics(
    State(verifier): State<JwtVerifier>,
    State(feed): State<FeedReadinessGate>,
) -> impl IntoResponse {
    let mut text = crate::operational_metrics::render();
    text.push_str(&readiness_detail(
        &verifier,
        &feed,
        crate::clock::unix_now(),
    ));
    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        text,
    )
}

#[cfg(test)]
#[path = "health_tests.rs"]
mod tests;
