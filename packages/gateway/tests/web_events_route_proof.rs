use axum::http::StatusCode;
use ellmgate_gateway::admin::{WebAccessEnforcement, WebAccessEventKind, WebAccessOutcome};
use serde_json::json;

#[path = "web_support/events.rs"]
mod web_events_support;
mod web_support;

use web_support::{blocklist_policy, harness};

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn web_activity_reaches_the_console_as_host_only_events_stamped_by_the_gateway() {
    let harness = harness().await.expect("harness");
    let quiet = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let recording = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Observe, true),
    );

    let reply = harness
        .post(
            "/api/v1/web-searches",
            Some(&quiet.token),
            &json!({ "query": "quarterly roadmap", "includeContent": false, "category": "news" })
                .to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::OK);
    let reply = harness
        .post(
            "/api/v1/web-fetches",
            Some(&quiet.token),
            &json!({ "url": "https://www.facebook.com/private/path?token=abc" }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    assert_eq!(reply.error_code(), Some("web_access_denied"));
    let reply = harness
        .post(
            "/api/v1/web-access-events",
            Some(&quiet.token),
            &json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "Evil.Test" }] })
                .to_string(),
        )
        .await.expect("reply");
    assert_eq!(reply.status, StatusCode::ACCEPTED);

    let reply = harness
        .post(
            "/api/v1/web-searches",
            Some(&recording.token),
            &json!({ "query": "competitor pricing", "includeContent": false }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::OK);

    let events = harness.events_eventually(quiet.tenant, 3).await;
    assert_eq!(events.len(), 3, "{events:?}");
    let user = quiet.user.as_uuid().to_string();
    assert!(events.iter().all(|event| event.user_subject == user));

    let search = events
        .iter()
        .find(|event| event.kind == WebAccessEventKind::Search)
        .expect("search event");
    assert_eq!(search.outcome, WebAccessOutcome::Allowed);
    assert_eq!(search.result_count, Some(2));
    assert_eq!(search.withheld_count, Some(1));
    assert_eq!(search.category.as_deref(), Some("news"));
    assert!(
        search.query.is_none(),
        "terms are recorded only when opted in"
    );

    let fetch = events
        .iter()
        .find(|event| event.kind == WebAccessEventKind::Fetch)
        .expect("fetch event");
    assert_eq!(fetch.outcome, WebAccessOutcome::Blocked);
    assert_eq!(fetch.host.as_deref(), Some("www.facebook.com"));
    let wire = serde_json::to_string(fetch).unwrap();
    assert!(!wire.contains("private/path") && !wire.contains("token=abc"));

    let shell = events
        .iter()
        .find(|event| event.kind == WebAccessEventKind::ShellEgress)
        .expect("shell event");
    assert_eq!(shell.outcome, WebAccessOutcome::Blocked);
    assert_eq!(shell.host.as_deref(), Some("evil.test"));

    let recorded = harness.events_eventually(recording.tenant, 1).await;
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].query.as_deref(), Some("competitor pricing"));
    assert_eq!(recorded[0].withheld_count, Some(1));
    assert_eq!(
        recorded[0].detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::ObserveMode)
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_unrecognised_host_block_reaches_the_console_without_its_host() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        ellmgate_gateway::admin::WebAccessPolicy {
            blocked_categories: vec![String::from("adult")],
            ..blocklist_policy(WebAccessEnforcement::Enforce, false)
        },
    );

    let reply = harness
        .post(
            "/api/v1/web-fetches",
            Some(&caller.token),
            &json!({ "url": "https://a..b.example/" }).to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    let reply = harness
        .post(
            "/api/v1/web-access-events",
            Some(&caller.token),
            &json!({ "events": [
                { "kind": "shell_egress", "outcome": "blocked", "host": "a..b.example", "detail": "unrecognised_host" }
            ] })
            .to_string(),
        )
        .await.expect("reply");
    assert_eq!(reply.status, StatusCode::ACCEPTED);
    assert_eq!(reply.body, json!({ "data": { "accepted": 1 } }));

    let events = harness.events_eventually(caller.tenant, 2).await;
    assert_eq!(events.len(), 2, "{events:?}");
    assert!(events.iter().all(|event| event.host.is_none()));
    let fetch = events
        .iter()
        .find(|event| event.kind == WebAccessEventKind::Fetch)
        .expect("fetch event");
    assert_eq!(fetch.outcome, WebAccessOutcome::Blocked);
    assert_eq!(
        fetch.detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost)
    );
    assert!(!fetch.client_reported);
    let shell = events
        .iter()
        .find(|event| event.kind == WebAccessEventKind::ShellEgress)
        .expect("shell event");
    assert_eq!(shell.outcome, WebAccessOutcome::Blocked);
    assert_eq!(
        shell.detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost)
    );
    assert!(shell.client_reported);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_url_shaped_device_host_still_refuses_the_batch() {
    let harness = harness().await.expect("harness");
    let caller = harness.admin.principal(
        true,
        true,
        blocklist_policy(WebAccessEnforcement::Enforce, false),
    );
    let reply = harness
        .post(
            "/api/v1/web-access-events",
            Some(&caller.token),
            &json!({ "events": [
                { "kind": "shell_egress", "outcome": "blocked", "host": "https://evil.test/path" }
            ] })
            .to_string(),
        )
        .await
        .expect("reply");
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
}
