use anyhow::Context as _;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use ellmgate_gateway::admin::WebAccessEnforcement;
use serde_json::json;

mod web_support;

use web_support::{DEPLOYMENT_TENANT, Harness, Reply, SERVICE_TOKEN, blocklist_policy, harness};

impl Reply {
    fn retry_after(&self) -> Option<&str> {
        self.headers
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
    }
}

impl Harness {
    async fn get(&self, path: &str, token: Option<&str>) -> anyhow::Result<Reply> {
        let mut builder = Request::builder().method("GET").uri(path);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        self.send(builder.body(Body::empty()).context("request")?)
            .await
    }

    async fn health(&self, query: &str, service_token: Option<&str>) -> anyhow::Result<Reply> {
        let mut builder = Request::builder()
            .method("GET")
            .uri(format!("{HEALTH}{query}"));
        if let Some(token) = service_token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        self.send(builder.body(Body::empty()).context("request")?)
            .await
    }
}

const SEARCH: &str = "/api/v1/web-searches";
const HEALTH: &str = "/internal/v1/console/web-search/health";
const FETCH: &str = "/api/v1/web-fetches";
const EVENTS: &str = "/api/v1/web-access-events";

fn search_body() -> String {
    json!({ "query": "rust async", "includeContent": false }).to_string()
}

fn shell_event_body() -> String {
    json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "evil.test" }] })
        .to_string()
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn every_web_route_refuses_a_caller_without_credentials() {
    let harness = harness().await.expect("harness");
    for (path, body) in [
        (SEARCH, search_body()),
        (FETCH, json!({ "url": "https://docs.rs/" }).to_string()),
        (EVENTS, shell_event_body()),
    ] {
        let reply = harness.post(path, None, &body).await.expect("reply");
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{path}");
        let reply = harness
            .post(path, Some("igk_not_a_real_key"), &body)
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{path}");
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_enterprise_gate_runs_before_every_web_route() {
    let harness = harness().await.expect("harness");
    let unlicensed = harness.admin.principal(
        false,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let disabled = harness.admin.principal(
        true,
        false,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    for (path, body) in [
        (SEARCH, search_body()),
        (FETCH, json!({ "url": "https://docs.rs/" }).to_string()),
        (EVENTS, shell_event_body()),
    ] {
        let reply = harness
            .post(path, Some(&unlicensed.token), &body)
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(reply.error_code(), Some("license_required"), "{path}");
        let reply = harness
            .post(path, Some(&disabled.token), &body)
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::FORBIDDEN, "{path}");
    }
    assert!(harness.admin.events_for(unlicensed.tenant).is_empty());
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn invalid_bodies_and_unknown_fields_are_400s() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let token = Some(caller.token.as_str());
    for (path, body) in [
        (SEARCH, String::from("not json")),
        (SEARCH, json!({ "query": "" }).to_string()),
        (SEARCH, json!({ "query": "x", "numResults": 99 }).to_string()),
        (SEARCH, json!({ "query": "x", "engine": "google" }).to_string()),
        (FETCH, json!({ "url": "ftp://files.test/x" }).to_string()),
        (FETCH, json!({ "url": "https://docs.rs/", "followRedirects": false }).to_string()),
        (EVENTS, json!({ "events": [] }).to_string()),
        (EVENTS, json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "https://evil.test/x" }] }).to_string()),
        (EVENTS, json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "evil.test", "tenantId": "x" }] }).to_string()),
        (EVENTS, json!({ "events": [{ "kind": "shell_egress", "outcome": "allowed", "host": "evil.test" }] }).to_string()),
    ] {
        let reply = harness.post(path, token, &body).await.expect("reply");
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{path} {body}");
        assert!(reply.body["error"]["message"].is_string(), "{path} {body}");
        assert_eq!(reply.body["error"]["status"], 400, "{path} {body}");
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn search_is_rate_limited_per_principal() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let mut statuses = Vec::new();
    for _ in 0..31 {
        statuses.push(
            harness
                .post(SEARCH, Some(&caller.token), &search_body())
                .await
                .expect("reply")
                .status,
        );
    }
    assert!(
        statuses[..30]
            .iter()
            .all(|status| *status == StatusCode::OK),
        "{statuses:?}"
    );
    assert_eq!(statuses[30], StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn fetch_and_events_are_rate_limited_per_principal() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let blocked = json!({ "url": "https://facebook.com/" }).to_string();
    for _ in 0..60 {
        let reply = harness
            .post(FETCH, Some(&caller.token), &blocked)
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
    }
    let reply = harness
        .post(FETCH, Some(&caller.token), &blocked)
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(reply.error_code(), Some("web_rate_limited"));
    let retry_after: u64 = reply
        .retry_after()
        .and_then(|value| value.parse().ok())
        .expect("a 429 carries Retry-After");
    assert!((1..=60).contains(&retry_after));

    for _ in 0..60 {
        let reply = harness
            .post(EVENTS, Some(&caller.token), &shell_event_body())
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::ACCEPTED);
    }
    let reply = harness
        .post(EVENTS, Some(&caller.token), &shell_event_body())
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn search_withholds_blocked_results_in_enforce_mode_and_not_in_observe_mode() {
    let harness = harness().await.expect("harness");
    let enforcing = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let reply = harness
        .post(SEARCH, Some(&enforcing.token), &search_body())
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(reply.body["data"]["withheld"], 1);
    assert_eq!(reply.body["data"]["results"].as_array().unwrap().len(), 2);

    let observing = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Observe, false),
    );
    let reply = harness
        .post(SEARCH, Some(&observing.token), &search_body())
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(reply.body["data"]["withheld"], 0);
    assert_eq!(reply.body["data"]["results"].as_array().unwrap().len(), 3);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn fetch_denies_blocked_hosts_in_enforce_mode_and_always_refuses_private_addresses() {
    let harness = harness().await.expect("harness");
    let enforcing = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let reply = harness
        .post(
            FETCH,
            Some(&enforcing.token),
            &json!({ "url": "https://m.facebook.com/profile" }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    assert_eq!(reply.error_code(), Some("web_access_denied"));
    assert_eq!(
        reply.body["error"]["message"],
        "This organisation's web access policy does not permit this web request. Do not try to reach it another way."
    );
    assert_eq!(reply.body["error"]["code"], "web_access_denied");
    assert_eq!(
        reply.body["error"]["details"],
        json!({ "host": "m.facebook.com", "reason": "custom_domain" })
    );

    let observing = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Observe, false),
    );
    for caller in [&enforcing, &observing] {
        let reply = harness
            .post(
                FETCH,
                Some(&caller.token),
                &json!({ "url": "http://169.254.169.254/latest/meta-data" }).to_string(),
            )
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
        assert_eq!(reply.error_code(), Some("web_private_address"));
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn client_reported_events_are_accepted_with_a_count() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let body = json!({ "events": [
        { "kind": "shell_egress", "outcome": "blocked", "host": "evil.test" },
        { "kind": "shell_egress", "outcome": "would_block", "host": "Other.Test" }
    ] })
    .to_string();
    let reply = harness
        .post(EVENTS, Some(&caller.token), &body)
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::ACCEPTED);
    assert_eq!(reply.body, json!({ "data": { "accepted": 2 } }));
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_health_route_is_service_token_only() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let query = String::new();
    assert_eq!(
        harness.health(&query, None).await.expect("reply").status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        harness
            .health(&query, Some("wrong-token"))
            .await
            .expect("reply")
            .status,
        StatusCode::UNAUTHORIZED
    );
    let reply = harness
        .send(
            axum::http::Request::builder()
                .uri(format!("{HEALTH}{query}"))
                .header("authorization", format!("Bearer {}", caller.token))
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .expect("reply");
    assert_eq!(
        reply.status,
        StatusCode::UNAUTHORIZED,
        "a user credential must never open an admin route"
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_health_route_validates_its_query() {
    let harness = harness().await.expect("harness");
    for query in [
        "?tenantId=not-a-uuid",
        "?tenantId=6f1d3c9e-0b6a-4d21-9b0e-7c2f5a4d8e10",
        "?extra=1",
    ] {
        let reply = harness
            .health(query, Some(SERVICE_TOKEN))
            .await
            .expect("reply");
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{query}");
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_health_route_reports_the_probed_index() {
    let harness = harness().await.expect("harness");
    harness.admin.principal_in(
        ellmgate_gateway::ids::TenantId::new(DEPLOYMENT_TENANT),
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let reply = harness
        .health("", Some(SERVICE_TOKEN))
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(
        reply
            .headers
            .get("cache-control")
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let reply = Reply {
        body: reply.body["data"].clone(),
        ..reply
    };
    assert!(reply.body.get("backend").is_none(), "{}", reply.body);
    assert!(
        matches!(reply.body["status"].as_str(), Some("ok" | "degraded")),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.body["categories"]["general"]["enabled"],
        json!(["brave", "duckduckgo"])
    );
    assert!(reply.body["checkedAt"].is_string());
    for category in ["general", "news", "it", "science"] {
        assert!(reply.body["categories"][category]["recentlyUnresponsive"].is_array());
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_community_gateway_refuses_to_send_secrets_to_the_web() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, true),
    );
    let secret = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    let reply = harness
        .post(
            SEARCH,
            Some(&caller.token),
            &json!({ "query": format!("rotate {secret}"), "includeContent": false }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
    assert!(!reply.body.to_string().contains(secret));
    let reply = harness
        .post(
            FETCH,
            Some(&caller.token),
            &json!({ "url": format!("https://docs.rs/?key={secret}") }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_community_gateway_refuses_wiki_reads_with_license_required() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, true),
    );
    for path in ["/api/v1/wiki/sections"] {
        let reply = harness.get(path, Some(&caller.token)).await.expect("reply");
        assert_eq!(reply.status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(reply.error_code(), Some("license_required"), "{path}");
        assert_eq!(reply.body["error"]["code"], json!("license_required"));
    }
}
