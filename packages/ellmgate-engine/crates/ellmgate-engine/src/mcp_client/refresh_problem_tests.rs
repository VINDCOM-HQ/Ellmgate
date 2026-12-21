use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use ellmgate_engine_api::mcp::McpInventoryProblem;

use super::{FetchOutcome, fetch_inventory, refusal_problem};
use crate::clock::{SystemClock, TestClock};
use crate::mcp_client::{ERROR_CODE_HEADER, Inventory, routes, testing};

const EMPTY_INVENTORY: &str = r#"{ "data": {
    "generation": "gen-empty",
    "policyVersion": "mcp-grant-v1",
    "governanceMode": "enforce",
    "servers": [],
    "tools": [],
    "serversPendingAuthorization": []
} }"#;

async fn stub_gateway(
    status: StatusCode,
    code: Option<&'static str>,
    body: &'static str,
) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let router = axum::Router::new().route(
        "/api/v1/mcp-inventory",
        axum::routing::get(move || async move {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
            if let Some(code) = code {
                headers.insert(ERROR_CODE_HEADER, HeaderValue::from_static(code));
            }
            (status, headers, body)
        }),
    );
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    crate::gateway_device::fixture_url(address)
}

async fn outcome_from(base_url: String) -> FetchOutcome {
    let endpoint = crate::gateway::Endpoint {
        base_url,
        token: String::from("test-session-token"),
    };
    fetch_inventory(
        &reqwest::Client::new(),
        &endpoint,
        None,
        Arc::new(SystemClock),
        None,
    )
    .await
}

fn problem_of(outcome: FetchOutcome) -> Option<McpInventoryProblem> {
    match outcome {
        FetchOutcome::Failed(problem) => Some(problem),
        FetchOutcome::Fresh(_) | FetchOutcome::Unmodified => None,
    }
}

#[test]
fn each_refusal_maps_to_a_closed_problem() {
    let cases = [
        (
            StatusCode::UNAUTHORIZED,
            None,
            McpInventoryProblem::SignInRequired,
        ),
        (
            StatusCode::FORBIDDEN,
            Some("persona_not_available"),
            McpInventoryProblem::PersonaUnavailable,
        ),
        (
            StatusCode::FORBIDDEN,
            Some("mcp_tool_denied"),
            McpInventoryProblem::AccessRefused,
        ),
        (
            StatusCode::FORBIDDEN,
            Some("user_disabled"),
            McpInventoryProblem::AccessRefused,
        ),
        (
            StatusCode::FORBIDDEN,
            None,
            McpInventoryProblem::AccessRefused,
        ),
        (
            StatusCode::TOO_MANY_REQUESTS,
            None,
            McpInventoryProblem::GatewayUnavailable,
        ),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            None,
            McpInventoryProblem::GatewayUnavailable,
        ),
        (
            StatusCode::BAD_GATEWAY,
            None,
            McpInventoryProblem::GatewayUnavailable,
        ),
    ];
    for (status, code, expected) in cases {
        assert_eq!(refusal_problem(status, code), expected, "{status} {code:?}");
    }
}

#[tokio::test]
async fn a_gateway_refusal_is_recorded_as_its_problem_not_as_staleness() {
    let base = stub_gateway(
        StatusCode::FORBIDDEN,
        Some("persona_not_available"),
        r#"{"error":{"code":"persona_not_available","message":"persona not available","status":403}}"#,
    )
    .await;
    assert_eq!(
        problem_of(outcome_from(base).await),
        Some(McpInventoryProblem::PersonaUnavailable)
    );

    let base = stub_gateway(
        StatusCode::FORBIDDEN,
        Some("mcp_tool_denied"),
        r#"{"error":{"code":"mcp_tool_denied","message":"denied","status":403}}"#,
    )
    .await;
    assert_eq!(
        problem_of(outcome_from(base).await),
        Some(McpInventoryProblem::AccessRefused)
    );

    let base = stub_gateway(
        StatusCode::UNAUTHORIZED,
        Some("unauthenticated"),
        r#"{"error":{"code":"unauthenticated","message":"x","status":401}}"#,
    )
    .await;
    assert_eq!(
        problem_of(outcome_from(base).await),
        Some(McpInventoryProblem::SignInRequired)
    );
}

#[tokio::test]
async fn an_unreachable_or_failing_gateway_is_reported_as_unavailable() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("free port");
    let address = listener.local_addr().expect("free port address");
    drop(listener);
    assert_eq!(
        problem_of(outcome_from(crate::gateway_device::fixture_url(address)).await),
        Some(McpInventoryProblem::GatewayUnavailable)
    );

    let base = stub_gateway(StatusCode::SERVICE_UNAVAILABLE, None, "{}").await;
    assert_eq!(
        problem_of(outcome_from(base).await),
        Some(McpInventoryProblem::GatewayUnavailable)
    );
}

#[tokio::test]
async fn an_empty_policy_loads_as_fresh_with_no_servers() {
    let base = stub_gateway(StatusCode::OK, None, EMPTY_INVENTORY).await;
    let FetchOutcome::Fresh(inventory) = outcome_from(base).await else {
        panic!("an empty inventory is a successful load");
    };
    let served = routes::inventory_view(&inventory);
    assert!(served.loaded);
    assert!(!served.stale);
    assert_eq!(served.refresh_problem, None);
    assert!(served.servers.is_empty());
    assert!(served.tools.is_empty());
}

#[test]
fn a_never_loaded_inventory_is_not_called_stale_and_carries_its_problem() {
    let mut inventory = Inventory::empty(Arc::new(SystemClock));
    let pending = routes::inventory_view(&inventory);
    assert!(!pending.loaded);
    assert!(!pending.stale, "nothing loaded is not a stale policy");
    assert_eq!(pending.refresh_problem, None);
    assert!(
        inventory.freshness().is_err(),
        "calls still fail closed until a policy loads"
    );

    inventory.refresh_problem = Some(McpInventoryProblem::AccessRefused);
    let refused = routes::inventory_view(&inventory);
    assert!(!refused.stale);
    assert_eq!(
        refused.refresh_problem,
        Some(McpInventoryProblem::AccessRefused)
    );
    let wire = serde_json::to_value(&refused).expect("view serialises");
    assert_eq!(wire["refreshProblem"], "access_refused");
}

#[test]
fn only_a_loaded_policy_past_its_ceiling_is_stale() {
    let clock = Arc::new(TestClock::new(1_000_000));
    let inventory = testing::inventory_with(clock.clone(), 1_000_000, 300, Vec::new());
    assert!(!routes::inventory_view(&inventory).stale);
    clock.advance_ms(300_001);
    let served = routes::inventory_view(&inventory);
    assert!(served.stale);
    assert!(served.loaded);
    let wire = serde_json::to_value(&served).expect("view serialises");
    assert!(wire.get("refreshProblem").is_none());
}
