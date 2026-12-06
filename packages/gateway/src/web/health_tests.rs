use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::Router;
use axum::routing::get;

use super::*;

fn config_json() -> serde_json::Value {
    serde_json::json!({
        "engines": [
            { "name": "brave", "enabled": true, "categories": ["general", "news"] },
            { "name": "duckduckgo", "enabled": true, "categories": ["general"] },
            { "name": "arxiv", "enabled": true, "categories": ["science"] },
            { "name": "github", "enabled": true, "categories": ["it"] },
            { "name": "bing", "enabled": false, "categories": ["general"] }
        ]
    })
}

fn config() -> SearxngConfig {
    serde_json::from_value(config_json()).unwrap()
}

fn unresponsive(entries: &[(&str, &[&str])]) -> BTreeMap<String, Vec<String>> {
    entries
        .iter()
        .map(|(category, engines)| {
            (
                (*category).to_string(),
                engines.iter().map(|engine| (*engine).to_string()).collect(),
            )
        })
        .collect()
}

#[test]
fn a_reachable_index_with_every_engine_answering_is_ok() {
    let health = report(&ProbeOutcome::Reachable(config()), &BTreeMap::new());
    assert_eq!(health.status, HealthStatus::Ok);
    assert!(health.reason.is_none());
    assert_eq!(
        health.categories["general"].enabled,
        vec![String::from("brave"), String::from("duckduckgo")]
    );
    assert_eq!(
        health.categories["science"].enabled,
        vec![String::from("arxiv")]
    );
    assert_eq!(health.categories.len(), 4);
}

#[test]
fn some_recently_unresponsive_engines_make_the_index_degraded() {
    let health = report(
        &ProbeOutcome::Reachable(config()),
        &unresponsive(&[("general", &["brave"])]),
    );
    assert_eq!(health.status, HealthStatus::Degraded);
    assert_eq!(
        health.categories["general"].recently_unresponsive,
        vec![String::from("brave")]
    );
}

#[test]
fn every_general_engine_recently_unresponsive_means_down() {
    let health = report(
        &ProbeOutcome::Reachable(config()),
        &unresponsive(&[("general", &["brave", "duckduckgo"])]),
    );
    assert_eq!(health.status, HealthStatus::Down);
    assert_eq!(
        health.reason,
        Some(HealthReason::GeneralEnginesUnresponsive)
    );
}

#[test]
fn an_unreachable_index_is_down_and_an_unconfigured_one_is_not_configured() {
    assert_eq!(
        report(&ProbeOutcome::Unreachable, &BTreeMap::new()).status,
        HealthStatus::Down
    );
    let unconfigured = report(&ProbeOutcome::NotConfigured, &BTreeMap::new());
    assert_eq!(unconfigured.status, HealthStatus::NotConfigured);
    assert!(unconfigured.categories["general"].enabled.is_empty());
}

#[test]
fn an_index_with_no_general_engines_is_down() {
    let health = report(
        &ProbeOutcome::Reachable(SearxngConfig::default()),
        &BTreeMap::new(),
    );
    assert_eq!(health.status, HealthStatus::Down);
}

#[test]
fn an_engine_that_is_not_enabled_does_not_degrade_the_index() {
    let health = report(
        &ProbeOutcome::Reachable(config()),
        &unresponsive(&[("general", &["bing"])]),
    );
    assert_eq!(health.status, HealthStatus::Ok);
}

#[test]
fn the_report_serialises_with_the_contract_shape() {
    let health = report(
        &ProbeOutcome::Reachable(config()),
        &unresponsive(&[("news", &["brave"])]),
    );
    let wire = serde_json::to_value(&health).unwrap();
    assert_eq!(wire["status"], "degraded");
    assert!(wire.get("backend").is_none());
    assert!(wire["checkedAt"].as_str().is_some());
    assert_eq!(
        wire["categories"]["news"]["recentlyUnresponsive"][0],
        "brave"
    );
    assert!(wire["categories"]["it"]["enabled"].is_array());
    assert_eq!(
        serde_json::to_value(HealthStatus::NotConfigured).unwrap(),
        "not_configured"
    );
}

#[test]
fn keys_are_per_backend_and_category_and_never_contain_the_url() {
    let key = unresponsive_key("https://search.internal.example:8443/", "general");
    assert!(key.starts_with("ibgw:web:health:unresponsive:"));
    assert!(key.ends_with(":general"));
    assert!(!key.contains("internal.example"));
    assert_eq!(
        unresponsive_key("https://search.internal.example:8443", "general"),
        key
    );
    assert_ne!(unresponsive_key("http://other:8080", "general"), key);
}

async fn serve_config(probes: Arc<AtomicUsize>, searches: Arc<AtomicUsize>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route(
            "/config",
            get(move || {
                let probes = probes.clone();
                async move {
                    probes.fetch_add(1, Ordering::SeqCst);
                    axum::Json(config_json())
                }
            }),
        )
        .route(
            "/search",
            get(move || {
                let searches = searches.clone();
                async move {
                    searches.fetch_add(1, Ordering::SeqCst);
                    axum::Json(serde_json::json!({ "results": [] }))
                }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://127.0.0.1:{port}")
}

#[tokio::test]
async fn the_probe_reads_config_and_never_runs_a_search() {
    let probes = Arc::new(AtomicUsize::new(0));
    let searches = Arc::new(AtomicUsize::new(0));
    let base = serve_config(probes.clone(), searches.clone()).await;
    let client = crate::web::searxng::search_client().unwrap();
    let outcome = probe_index(&client, &base).await;
    assert!(matches!(outcome, ProbeOutcome::Reachable(_)));
    assert_eq!(probes.load(Ordering::SeqCst), 1);
    assert_eq!(searches.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_probe_of_a_closed_port_is_unreachable() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let client = crate::web::searxng::search_client().unwrap();
    let outcome = probe_index(&client, &format!("http://127.0.0.1:{port}")).await;
    assert_eq!(outcome, ProbeOutcome::Unreachable);
    assert_eq!(
        probe_index(&client, "file:///etc").await,
        ProbeOutcome::Unreachable
    );
}

#[tokio::test]
async fn unresponsive_engines_are_shared_through_redis_when_it_is_available() {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL")
        .unwrap_or_else(|_| String::from("redis://127.0.0.1:6379/15"));
    let Ok(client) = redis::Client::open(url) else {
        return;
    };
    let Ok(Ok(connection)) =
        tokio::time::timeout(Duration::from_secs(2), ConnectionManager::new(client)).await
    else {
        return;
    };
    let backend = format!("http://index-{}.test", uuid::Uuid::new_v4());
    record_unresponsive(
        &connection,
        &backend,
        "general",
        &[String::from("brave"), String::from("brave"), String::new()],
    )
    .await;
    record_unresponsive(&connection, &backend, "general", &[String::from("ahmia")]).await;
    assert_eq!(
        recently_unresponsive(&connection, &backend, "general").await,
        vec![String::from("ahmia"), String::from("brave")]
    );
    assert!(
        recently_unresponsive(&connection, &backend, "news")
            .await
            .is_empty()
    );
}

#[test]
fn the_probe_gives_up_before_the_admin_console_does() {
    assert!(PROBE_TIMEOUT < Duration::from_secs(5));
}

#[test]
fn an_unavailable_index_client_is_reported_down_with_a_closed_reason() {
    let health = report(&ProbeOutcome::ClientUnavailable, &BTreeMap::new());
    assert_eq!(health.status, HealthStatus::Down);
    assert_eq!(health.reason, Some(HealthReason::ClientUnavailable));
    let wire = serde_json::to_value(&health).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(wire["reason"], "client_unavailable");
    assert!(wire.get("message").is_none());
}
