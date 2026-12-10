use std::sync::Arc;
use std::time::{Duration, Instant};

use ellmgate_engine::clock::TestClock;
use ellmgate_engine::mcp_client::{DispatchFailure, Inventory};
use ellmgate_engine::mcp_gateway_test_server::{
    CallBehaviour, GovernedInventory, McpGatewayTestServer, unreachable_endpoint,
};
use ellmgate_engine::prompt::{McpGateProbe, dispatch_mcp_tool_through_the_gate};
use ellmgate_engine::tools::{ToolContext, ToolResult};
use serde_json::{Value, json};

const SERVER: &str = "github";
const TOOL: &str = "search";
const STALENESS_CEILING_MS: u64 = 300 * 1000;

static GOVERNED_INVENTORY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn ruleset(action: &str) -> Vec<Value> {
    vec![json!({ "permission": TOOL, "action": action, "pattern": "*" })]
}

async fn dispatch(
    endpoint: Option<&ellmgate_engine::gateway::Endpoint>,
    inventory: &Inventory,
    session_id: &str,
    rules: &[Value],
) -> (anyhow::Result<ToolResult>, bool) {
    dispatch_mcp_tool_through_the_gate(McpGateProbe {
        client: &reqwest::Client::new(),
        endpoint,
        inventory,
        directory: &std::env::temp_dir().to_string_lossy(),
        session_id,
        ruleset: rules,
        agent_ruleset: &[],
        tool_name: TOOL,
        args: &json!({ "q": "ellmgate" }),
    })
    .await
}

fn safe_code(result: anyhow::Result<ToolResult>) -> String {
    result
        .expect_err("this call must not succeed")
        .downcast_ref::<DispatchFailure>()
        .expect("the refusal is typed, not a flattened string")
        .safe_code()
        .to_string()
}

async fn governed_inventory(
    server: &McpGatewayTestServer,
    clock: Arc<TestClock>,
) -> (Inventory, ellmgate_engine::gateway::Endpoint) {
    let endpoint = server.endpoint();
    ellmgate_engine::mcp_client::testing::install(Inventory::empty(clock));
    ellmgate_engine::mcp_client::refresh_inventory_from(&reqwest::Client::new(), &endpoint, true)
        .await;
    let inventory = ellmgate_engine::mcp_client::snapshot();
    assert!(
        inventory.tool(TOOL).is_some(),
        "the governed inventory really was fetched from the mock, so what follows is meaningful"
    );
    server.forget_requests();
    (inventory, endpoint)
}

#[tokio::test]
async fn a_denied_mcp_tool_call_never_reaches_the_gateway() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[TOOL])).await;
    let clock = Arc::new(TestClock::new(1_700_000_000_000));
    let (inventory, endpoint) = governed_inventory(&server, clock).await;

    server.set_call_behaviour(CallBehaviour::Slow {
        delay: Duration::from_secs(10),
        result: String::from("results"),
    });

    let started = Instant::now();
    let (result, halt) = dispatch(
        Some(&endpoint),
        &inventory,
        "seam-gate-denied",
        &ruleset("deny"),
    )
    .await;
    let elapsed = started.elapsed();

    assert_eq!(
        result
            .expect_err("a denied MCP tool call must not succeed")
            .to_string(),
        "Organisation Policy Denial"
    );
    assert!(
        !halt,
        "a policy denial is not a user rejection and must not halt the run loop"
    );
    assert_eq!(
        server.request_count(),
        0,
        "a denied call must be refused before egress, but the gateway recorded {:?}",
        server.paths()
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "the denial waited {elapsed:?} on a gateway that answers in 10s, so it was \
         not refused before egress"
    );

    server.set_call_behaviour(CallBehaviour::Answer {
        result: String::from("two matches"),
        is_error: false,
        generation_stale: false,
    });
    let (result, _) = dispatch(
        Some(&endpoint),
        &inventory,
        "seam-gate-allowed",
        &ruleset("allow"),
    )
    .await;
    assert_eq!(
        result.expect("the allowed call succeeds").output,
        "two matches"
    );
    assert_eq!(server.call_count(), 1);
    assert_eq!(server.call_requests()[0].string_field("tool"), Some(TOOL));
}

#[tokio::test]
async fn a_denial_still_holds_when_the_gateway_is_entirely_unreachable() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[TOOL])).await;
    let clock = Arc::new(TestClock::new(1_700_000_000_000));
    let (inventory, _) = governed_inventory(&server, clock).await;

    let dead = unreachable_endpoint().await;

    let (result, halt) = dispatch(
        Some(&dead),
        &inventory,
        "seam-gate-denied-offline",
        &ruleset("deny"),
    )
    .await;

    assert_eq!(
        result
            .expect_err("a denied call must not succeed offline either")
            .to_string(),
        "Organisation Policy Denial",
        "with the gateway down the denial must still be a denial, not a transport error: \
         a governance decision that degrades into 'unavailable' when the network fails \
         is a governance decision that can be switched off by unplugging a cable"
    );
    assert!(!halt);

    let (result, _) = dispatch(
        Some(&dead),
        &inventory,
        "seam-gate-allowed-offline",
        &ruleset("allow"),
    )
    .await;
    assert_eq!(safe_code(result), "mcp_unavailable");
}

#[tokio::test]
async fn the_human_is_still_asked_and_still_obeyed_with_the_gateway_down() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[TOOL])).await;
    let clock = Arc::new(TestClock::new(1_700_000_000_000));
    let (inventory, _) = governed_inventory(&server, clock).await;
    let dead = unreachable_endpoint().await;
    let session_id = "seam-gate-ask-offline";

    let asking = tokio::spawn({
        let inventory = inventory.clone();
        let dead = dead.clone();
        let session_id = session_id.to_string();
        async move { dispatch(Some(&dead), &inventory, &session_id, &ruleset("ask")).await }
    });

    let request_id = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(item) = ellmgate_engine::permission::list()
                .into_iter()
                .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
            {
                return item
                    .get("id")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .expect("a pending permission carries an id");
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the human must be asked even with the gateway unreachable");

    ellmgate_engine::permission::reply(
        &request_id,
        ellmgate_engine::permission::Reply::Reject(None),
        false,
    )
    .expect("the rejection is accepted");

    let (result, halt) = tokio::time::timeout(Duration::from_secs(5), asking)
        .await
        .expect("the reject is honoured promptly")
        .expect("the dispatch task completes");

    assert!(result.is_err(), "a rejected call must not succeed");
    assert!(
        halt,
        "a bare reject halts the run loop, offline exactly as online"
    );
    assert_eq!(
        server.request_count(),
        0,
        "the rejected call must not have reached any gateway"
    );
}

async fn every_local_tool_still_works(label: &str) {
    let root = std::env::temp_dir().join(format!("ellmgate-mcp-seam-{label}"));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).expect("a workspace for the local tools");
    let directory = root.to_string_lossy().to_string();
    let context = ToolContext {
        session_id: format!("seam-local-{label}"),
        message_id: String::from("msg-seam"),
        worktree: directory.clone(),
        cwd: directory.clone(),
        directory: directory.clone(),
    };
    let path = root.join("notes.txt");
    let path_text = path.to_string_lossy().to_string();

    let bash_rules = vec![json!({ "permission": "bash", "action": "allow", "pattern": "*" })];
    let (bash, _) = ellmgate_engine::prompt::dispatch_bash_through_the_gate(
        &directory,
        &bash_rules,
        &json!({ "command": "echo mcp-is-refused-but-bash-is-not", "description": "probe" }),
        ToolContext {
            session_id: context.session_id.clone(),
            message_id: context.message_id.clone(),
            worktree: context.worktree.clone(),
            cwd: context.cwd.clone(),
            directory: context.directory.clone(),
        },
    )
    .await;
    let bash = bash.expect("bash must still run");
    assert!(
        bash.output.contains("mcp-is-refused-but-bash-is-not"),
        "bash produced {:?}",
        bash.output
    );

    ellmgate_engine::tools::dispatch(
        "write",
        &json!({ "filePath": path_text, "content": "alpha\nbravo\n" }),
        &context,
    )
    .expect("write must still run");

    ellmgate_engine::tools::dispatch(
        "edit",
        &json!({ "filePath": path_text, "oldString": "bravo", "newString": "charlie" }),
        &context,
    )
    .expect("edit must still run");

    let read =
        ellmgate_engine::tools::dispatch("read", &json!({ "filePath": path_text }), &context)
            .expect("read must still run");
    assert!(
        read.output.contains("charlie"),
        "read must see the edit, but produced {:?}",
        read.output
    );

    let grep = ellmgate_engine::tools::dispatch(
        "grep",
        &json!({ "pattern": "charlie", "path": directory }),
        &context,
    )
    .expect("grep must still run");
    assert!(
        grep.output.contains("notes.txt"),
        "grep must find the file, but produced {:?}",
        grep.output
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn an_unreachable_gateway_closes_mcp_and_leaves_every_other_tool_working() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[TOOL])).await;
    let clock = Arc::new(TestClock::new(1_700_000_000_000));
    let (fresh, endpoint) = governed_inventory(&server, clock.clone()).await;

    server.set_call_behaviour(CallBehaviour::Answer {
        result: String::from("results"),
        is_error: false,
        generation_stale: false,
    });
    let (result, _) = dispatch(
        Some(&endpoint),
        &fresh,
        "seam-closed-baseline",
        &ruleset("allow"),
    )
    .await;
    assert_eq!(
        result.expect("callable while the gateway is up").output,
        "results"
    );

    let dead = server.stop();
    clock.advance_ms(STALENESS_CEILING_MS + 1);
    ellmgate_engine::mcp_client::refresh_inventory_from(&reqwest::Client::new(), &dead, true).await;
    let aged = ellmgate_engine::mcp_client::snapshot();

    let (result, halt) = tokio::time::timeout(
        Duration::from_secs(5),
        dispatch(Some(&dead), &aged, "seam-closed-offline", &ruleset("allow")),
    )
    .await
    .expect("a stale policy must refuse without waiting on anything");
    assert_eq!(
        safe_code(result),
        "mcp_policy_stale",
        "with no policy it can prove, MCP must refuse rather than fall back to the last \
         thing it happened to be told"
    );
    assert!(!halt, "a stale policy is not a user rejection");

    every_local_tool_still_works("unreachable").await;
}

#[tokio::test]
async fn an_inventory_past_the_staleness_ceiling_closes_mcp_without_touching_the_gateway() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(GovernedInventory::offering(SERVER, &[TOOL])).await;
    let clock = Arc::new(TestClock::new(1_700_000_000_000));
    let (inventory, endpoint) = governed_inventory(&server, clock.clone()).await;

    server.set_call_behaviour(CallBehaviour::Answer {
        result: String::from("results"),
        is_error: false,
        generation_stale: false,
    });
    clock.advance_ms(STALENESS_CEILING_MS);
    let (result, _) = dispatch(
        Some(&endpoint),
        &inventory,
        "seam-ceiling-at",
        &ruleset("allow"),
    )
    .await;
    assert_eq!(
        result
            .expect("exactly at the ceiling is still fresh")
            .output,
        "results"
    );
    assert_eq!(server.call_count(), 1);

    clock.advance_ms(1);
    let (result, _) = dispatch(
        Some(&endpoint),
        &inventory,
        "seam-ceiling-past",
        &ruleset("allow"),
    )
    .await;
    assert_eq!(safe_code(result), "mcp_policy_stale");
    assert_eq!(
        server.call_count(),
        1,
        "one millisecond past the ceiling the call must not leave the engine, but the \
         gateway recorded {:?}",
        server.paths()
    );

    every_local_tool_still_works("ceiling").await;
}
