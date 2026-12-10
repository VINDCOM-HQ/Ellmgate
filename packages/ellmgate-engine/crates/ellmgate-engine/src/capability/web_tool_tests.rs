use serde_json::{Value, json};

use super::test_support::{Outcome, controls, settle, under};

const BASH: &str = "/bin/bash";

fn base() -> Value {
    json!({ "permission": "*", "pattern": "*", "action": "allow" })
}

fn organisation(position: u64, rule: Value) -> Value {
    let fields = rule
        .as_object()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .chain([
            (String::from("managed"), Value::Bool(true)),
            (String::from("position"), Value::from(position)),
        ])
        .collect();
    Value::Object(fields)
}

fn stack(rules: Vec<Value>) -> Vec<Value> {
    std::iter::once(base())
        .chain(
            rules.into_iter().enumerate().map(|(index, rule)| {
                organisation(u64::try_from(index).unwrap_or(u64::MAX) + 1, rule)
            }),
        )
        .collect()
}

fn network(pattern: &str, action: &str) -> Value {
    json!({ "permission": "capability:network_outbound", "pattern": pattern, "action": action })
}

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

async fn search(session: &str, ruleset: &[Value]) -> Outcome {
    settle(
        session,
        BASH,
        "websearch",
        json!({ "query": "rust release notes" }),
        ruleset,
    )
    .await
}

async fn fetch(session: &str, url: &str, ruleset: &[Value]) -> Outcome {
    settle(session, BASH, "webfetch", json!({ "url": url }), ruleset).await
}

#[tokio::test]
async fn no_network_refuses_web_search_and_web_fetch_and_withholds_them() {
    let _guard = lock().await;
    let entries = json!([{ "id": "block_network", "version": 1 }]);
    let session = under("web-no-network", entries.clone());
    assert!(search(&session, &[base()]).await.denied());
    assert!(
        fetch(&session, "https://docs.example.com/a", &[base()])
            .await
            .denied()
    );
    let active = controls(entries);
    assert!(!active.offers("websearch", false));
    assert!(!active.offers("webfetch", false));
    let bundle = controls(json!([{ "id": "maximum_restriction", "version": 1 }]));
    assert!(!bundle.offers("websearch", false));
    assert!(!bundle.offers("webfetch", false));
}

#[tokio::test]
async fn a_network_capability_rule_governs_web_fetch_by_url() {
    let _guard = lock().await;
    let session = under("web-fetch-url", json!([]));
    let rules = stack(vec![network("https://blocked.example.com/*", "deny")]);
    assert!(
        fetch(&session, "https://blocked.example.com/page", &rules)
            .await
            .denied()
    );
    assert!(
        fetch(&session, "https://docs.example.com/page", &rules)
            .await
            .allowed()
    );
}

#[tokio::test]
async fn a_network_capability_rule_governs_web_search_only_when_it_covers_everything() {
    let _guard = lock().await;
    let session = under("web-search-every", json!([]));
    for pattern in ["*", "**", "* *"] {
        let rules = stack(vec![network(pattern, "deny")]);
        assert!(search(&session, &rules).await.denied(), "{pattern}");
    }
    for pattern in ["https://docs.example.com/*", "rust*", "?"] {
        let rules = stack(vec![network(pattern, "deny")]);
        assert!(search(&session, &rules).await.allowed(), "{pattern}");
    }
    let unordered = vec![base(), network("*", "deny")];
    assert!(search(&session, &unordered).await.denied());
}

#[tokio::test]
async fn the_top_rule_decides_between_web_search_and_the_network_capability() {
    let _guard = lock().await;
    let session = under("web-search-order", json!([]));
    let search_allowed_on_top = stack(vec![
        network("*", "deny"),
        json!({ "permission": "websearch", "pattern": "*", "action": "allow" }),
    ]);
    assert!(search(&session, &search_allowed_on_top).await.allowed());
    let network_denied_on_top = stack(vec![
        json!({ "permission": "websearch", "pattern": "*", "action": "allow" }),
        network("*", "deny"),
    ]);
    assert!(search(&session, &network_denied_on_top).await.denied());
}

#[tokio::test]
async fn a_network_intent_rule_for_every_tool_covers_web_search_like_the_gateway() {
    let _guard = lock().await;
    let session = under("web-search-intent", json!([]));
    let every_url = stack(vec![
        json!({ "permission": "*", "pattern": "*", "intent": "network", "urlPattern": "*", "action": "deny" }),
    ]);
    assert!(search(&session, &every_url).await.denied());
    let one_site = stack(vec![
        json!({ "permission": "*", "pattern": "*", "intent": "network", "urlPattern": "https://docs.example.com/*", "action": "deny" }),
    ]);
    assert!(search(&session, &one_site).await.allowed());
}
