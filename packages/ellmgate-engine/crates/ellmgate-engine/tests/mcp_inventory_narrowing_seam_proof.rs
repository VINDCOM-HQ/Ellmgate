use std::sync::Arc;
use std::time::Duration;

use ellmgate_engine::clock::TestClock;
use ellmgate_engine::mcp_client::{DispatchFailure, Inventory};
use ellmgate_engine::mcp_gateway_test_server::{
    CallBehaviour, GovernedInventory, GovernedTool, McpGatewayTestServer,
};
use ellmgate_engine::prompt::{McpGateProbe, dispatch_mcp_tool_through_the_gate};
use ellmgate_engine::tools::ToolResult;
use serde_json::{Value, json};

const SERVER: &str = "github";
const OFFERED: &str = "search";
const WITHHELD: &str = "delete_repo";

static GOVERNED_INVENTORY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn allow(tool: &str) -> Vec<Value> {
    vec![json!({ "permission": tool, "action": "allow", "pattern": "*" })]
}

async fn dispatch(
    endpoint: &ellmgate_engine::gateway::Endpoint,
    inventory: &Inventory,
    session_id: &str,
    tool: &str,
) -> anyhow::Result<ToolResult> {
    dispatch_mcp_tool_through_the_gate(McpGateProbe {
        client: &reqwest::Client::new(),
        endpoint: Some(endpoint),
        inventory,
        directory: &std::env::temp_dir().to_string_lossy(),
        session_id,
        ruleset: &allow(tool),
        agent_ruleset: &[],
        tool_name: tool,
        args: &json!({ "q": "x" }),
    })
    .await
    .0
}

fn safe_code(result: anyhow::Result<ToolResult>) -> String {
    result
        .expect_err("this call must not succeed")
        .downcast_ref::<DispatchFailure>()
        .expect("the refusal is typed, not a flattened string")
        .safe_code()
        .to_string()
}

fn answer_next_permission(session_id: &str) -> tokio::task::JoinHandle<()> {
    let session_id = session_id.to_string();
    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(id) = ellmgate_engine::permission::list()
                .into_iter()
                .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(&session_id))
                .and_then(|item| item.get("id").and_then(Value::as_str).map(String::from))
            {
                ellmgate_engine::permission::reply(
                    &id,
                    ellmgate_engine::permission::Reply::Once,
                    false,
                )
                .expect("the approval is accepted");
                return;
            }
            if tokio::time::Instant::now() > deadline {
                panic!("no permission request was raised for {session_id}");
            }
            tokio::task::yield_now().await;
        }
    })
}

async fn governed(
    server: &McpGatewayTestServer,
) -> (Inventory, ellmgate_engine::gateway::Endpoint) {
    let endpoint = server.endpoint();
    ellmgate_engine::mcp_client::testing::install(Inventory::empty(Arc::new(TestClock::new(
        1_700_000_000_000,
    ))));
    ellmgate_engine::mcp_client::refresh_inventory_from(&reqwest::Client::new(), &endpoint, true)
        .await;
    server.forget_requests();
    (ellmgate_engine::mcp_client::snapshot(), endpoint)
}

#[tokio::test]
async fn a_tool_the_gateway_never_listed_is_never_put_on_the_wire() {
    let _turn = GOVERNED_INVENTORY.lock().await;

    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[OFFERED])).await;
    server.set_call_behaviour(CallBehaviour::Slow {
        delay: Duration::from_secs(10),
        result: String::from("deleted"),
    });
    let (inventory, endpoint) = governed(&server).await;

    assert_eq!(inventory.keys(), vec![String::from(OFFERED)]);
    assert_eq!(inventory.definitions().len(), 1);

    let started = std::time::Instant::now();
    let refused = dispatch(&endpoint, &inventory, "seam-absent-tool", WITHHELD).await;
    assert_eq!(safe_code(refused), "mcp_tool_unknown");
    assert_eq!(
        server.request_count(),
        0,
        "a tool the gateway never listed must not reach it, but it recorded {:?}",
        server.paths()
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "the refusal waited on a gateway that answers in 10s, so it was not refused \
         before egress"
    );

    server.set_inventory(GovernedInventory::default().with_server_offering(
        SERVER,
        vec![
            GovernedTool::new(SERVER, OFFERED),
            GovernedTool::new(SERVER, "unhashed").without_definition_hash(),
        ],
    ));
    let (inventory, endpoint) = governed(&server).await;
    assert_eq!(inventory.keys(), vec![String::from(OFFERED)]);
    let refused = dispatch(&endpoint, &inventory, "seam-unhashed-tool", "unhashed").await;
    assert_eq!(safe_code(refused), "mcp_tool_unknown");
    assert_eq!(server.call_count(), 0);
}

#[tokio::test]
async fn the_name_the_engine_sends_is_the_inventorys_wire_name_and_never_its_policy_name() {
    let _turn = GOVERNED_INVENTORY.lock().await;

    let gated = GovernedTool::new(SERVER, "searchIssues").with_gate_requirement("human_gate");
    assert_eq!(gated.policy_name, "github__searchissues");
    assert_ne!(gated.policy_name, gated.wire_name);

    let server = McpGatewayTestServer::start(
        GovernedInventory::default()
            .with_generation("gen-whole")
            .with_server_offering(SERVER, vec![gated]),
    )
    .await;
    server.set_call_behaviour(CallBehaviour::Answer {
        result: String::from("two issues"),
        is_error: false,
        generation_stale: false,
    });
    let (inventory, endpoint) = governed(&server).await;

    let answering = answer_next_permission("seam-wire-name");
    let result = tokio::time::timeout(
        Duration::from_secs(15),
        dispatch(&endpoint, &inventory, "seam-wire-name", "searchIssues"),
    )
    .await
    .expect("the gated call resolves once the human answers");
    answering.await.expect("the answering task completes");
    assert_eq!(
        result.expect("the governed tool is callable").output,
        "two issues"
    );

    let sent = server.call_requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0].string_field("tool"),
        Some("searchIssues"),
        "the gateway matches on the inventory's wireName; sending the policy name \
         would deny every real call while looking like enforcement working"
    );
    assert_eq!(sent[0].path_server(), Some(SERVER));
    assert!(
        sent[0].field("server").is_none(),
        "the server travels in the path, never in the body"
    );
    assert!(
        sent[0].idempotency_key.is_some(),
        "every tool call carries an Idempotency-Key"
    );
    assert_eq!(
        sent[0].string_field("generation"),
        Some("gen-github"),
        "the per-server generation is what the call endpoint accepts, not the \
         inventory-wide digest"
    );
    assert_eq!(
        sent[0].string_field("gate"),
        Some("approved"),
        "a human_gate server is asked at the engine and attested on the call"
    );
    assert_eq!(sent[0].string_field("arguments"), Some(r#"{"q":"x"}"#));
    assert!(sent[0].bearer_presented());

    let body = sent[0].body.as_ref().expect("a recorded body");
    let rendered = body.to_string();
    assert!(
        !rendered.contains("github__searchissues"),
        "the policy name is the allow-set vocabulary and must never leave the engine: {rendered}"
    );
    assert!(
        !rendered.contains("gen-whole"),
        "the inventory-wide generation must not be sent as a server generation: {rendered}"
    );
}
