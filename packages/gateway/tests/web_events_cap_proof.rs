use axum::http::StatusCode;
use ellmgate_gateway::admin::WebAccessEnforcement;
use serde_json::json;

#[path = "web_support/events.rs"]
mod web_events_support;
mod web_support;

use web_support::{blocklist_policy, harness};

const EVENTS: &str = "/api/v1/web-access-events";

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn client_reported_events_are_capped_per_tenant() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let full_batch: Vec<_> = (0..20)
        .map(|_| json!({ "kind": "shell_egress", "outcome": "would_block", "host": "evil.test" }))
        .collect();
    let body = json!({ "events": full_batch }).to_string();
    for _ in 0..30 {
        let reply = harness
            .post(EVENTS, Some(&caller.token), &body)
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::ACCEPTED);
        assert_eq!(reply.body["data"]["accepted"], 20);
    }
    let reply = harness
        .post(EVENTS, Some(&caller.token), &body)
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(reply.error_code(), Some("web_rate_limited"));
    assert!(reply.headers.get("retry-after").is_some());
    let recorded = harness.events_eventually(caller.tenant, 600).await;
    assert_eq!(recorded.len(), 600);
    assert!(
        recorded
            .iter()
            .all(|event| event.client_reported && event.detail.is_none())
    );
}
