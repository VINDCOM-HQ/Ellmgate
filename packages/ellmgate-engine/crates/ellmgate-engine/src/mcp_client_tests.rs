use std::collections::BTreeSet;
use std::path::Path as FsPath;

use super::*;
use crate::clock::TestClock;
use crate::mcp_client::dispatch::{
    WireCallPayload, failure_from_response, map_call_payload, with_auth_context,
};

const LIVE_INVENTORY: &[u8] = br#"{
    "generation": "gen-1",
    "policyVersion": "mcp-grant-v1",
    "governanceMode": "enforce",
    "servers": [
      { "serverName": "github", "gateRequirement": "none", "toolCount": 1, "generation": "gen-github" }
    ],
    "tools": [
      {
        "wireName": "github__search",
        "policyName": "github__search",
        "serverName": "github",
        "severity": "read",
        "definitionHash": "hash-search",
        "gateRequirement": "none",
        "function": {
          "name": "github__search",
          "description": "Search",
          "parameters": { "type": "object", "properties": { "q": { "type": "string" } } }
        }
      },
      {
        "wireName": "github__nohash",
        "policyName": "github__nohash",
        "serverName": "github",
        "severity": "read",
        "gateRequirement": "none",
        "function": { "name": "github__nohash", "parameters": {} }
      }
    ],
    "serversPendingAuthorization": [
      { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
    ]
}"#;

fn test_clock(now_ms: u64) -> Arc<TestClock> {
    Arc::new(TestClock::new(now_ms))
}

#[test]
fn an_unloaded_inventory_is_stale_and_never_dispatches() {
    let inventory = Inventory::empty(Arc::new(SystemClock));
    let failure = inventory
        .freshness()
        .expect_err("an inventory that was never fetched cannot authorise anything");
    assert_eq!(failure.safe_code(), CODE_POLICY_STALE);
}

#[test]
fn the_staleness_ceiling_is_driven_by_the_injected_clock() {
    let clock = test_clock(1_000_000);
    let inventory = testing::inventory_with(clock.clone(), 1_000_000, 300, Vec::new());
    assert!(inventory.freshness().is_ok());

    clock.advance_ms(300_000);
    assert!(
        inventory.freshness().is_ok(),
        "exactly at the ceiling is still fresh"
    );

    clock.advance_ms(1);
    let failure = inventory
        .freshness()
        .expect_err("one millisecond past the ceiling must fail closed");
    assert_eq!(failure.safe_code(), CODE_POLICY_STALE);
}

fn pending_row(server_name: &str) -> PendingServer {
    PendingServer {
        server_name: String::from(server_name),
        credential_mode: ellmgate_engine_api::mcp::McpCredentialMode::PerUserOauth,
        reason: ellmgate_engine_api::mcp::McpUnavailableReason::ExcludedByGovernance,
    }
}

#[test]
fn an_inventory_with_nothing_outstanding_keeps_the_long_refresh_interval() {
    let clock = test_clock(1_000_000);
    let inventory = testing::inventory_with(clock.clone(), 1_000_000, 300, Vec::new());

    clock.advance_ms(STATUS_REFRESH_INTERVAL_MS);
    assert!(
        !inventory.needs_background_refresh(),
        "a settled plane must cost no more traffic than it does today"
    );

    clock.advance_ms(1);
    assert!(inventory.needs_background_refresh());
}

#[test]
fn a_server_the_gateway_has_not_settled_yet_is_refetched_far_sooner() {
    let clock = test_clock(1_000_000);
    let mut inventory = testing::inventory_with(clock.clone(), 1_000_000, 300, Vec::new());
    inventory.pending = vec![pending_row("github")];

    assert!(
        !inventory.needs_background_refresh(),
        "a just-fetched answer is never refetched on the spot"
    );

    clock.advance_ms(UNSETTLED_REFRESH_INTERVAL_MS + 1);
    assert!(
        inventory.needs_background_refresh(),
        "the observed catalogue lands after the response that triggers it, so a client asking again must not be served a cached refusal"
    );
    const {
        assert!(
            UNSETTLED_REFRESH_INTERVAL_MS < STATUS_REFRESH_INTERVAL_MS,
            "an unsettled server is the case that deserves attention"
        )
    };
}

#[test]
fn an_inventory_with_nothing_pending_is_settled_and_keeps_the_status_interval() {
    let clock = test_clock(1_000_000);
    let inventory = testing::inventory_with(clock.clone(), 1_000_000, 300, Vec::new());

    clock.advance_ms(STATUS_REFRESH_INTERVAL_MS);
    assert!(!inventory.needs_background_refresh());
    clock.advance_ms(1);
    assert!(inventory.needs_background_refresh());
}

#[test]
fn an_inventory_that_was_never_loaded_is_always_refetched() {
    let inventory = Inventory::empty(test_clock(1_000_000));
    assert!(inventory.needs_background_refresh());
}

fn inventory_with_tool_field(field: &str, value: Option<&str>) -> Option<Inventory> {
    let mut document: Value = serde_json::from_slice(LIVE_INVENTORY).expect("fixture parses");
    let tool = document["tools"][0]
        .as_object_mut()
        .expect("the first tool is an object");
    match value {
        Some(value) => tool.insert(field.to_string(), json!(value)),
        None => tool.remove(field),
    };
    let body = serde_json::to_vec(&document).expect("fixture serialises");
    testing::parse(&body, Arc::new(SystemClock))
}

#[test]
fn every_declared_severity_maps_onto_its_engine_severity() {
    use ellmgate_gateway_api::mcp::McpToolSeverity;
    assert_eq!(Severity::from(McpToolSeverity::Read), Severity::Read);
    assert_eq!(Severity::from(McpToolSeverity::Unknown), Severity::Unknown);
    assert_eq!(
        Severity::from(McpToolSeverity::Destructive),
        Severity::Destructive
    );
    assert_eq!(Severity::from(McpToolSeverity::Forced), Severity::Forced);
    for (value, expected) in [
        ("read", Severity::Read),
        ("unknown", Severity::Unknown),
        ("destructive", Severity::Destructive),
        ("forced", Severity::Forced),
    ] {
        let inventory = inventory_with_tool_field("severity", Some(value)).expect("parses");
        assert_eq!(
            inventory
                .tool("github__search")
                .expect("tool kept")
                .severity,
            expected
        );
    }
}

#[test]
fn an_inventory_with_an_undeclared_or_missing_severity_is_rejected() {
    assert!(inventory_with_tool_field("severity", Some("nuclear")).is_none());
    assert!(inventory_with_tool_field("severity", Some("")).is_none());
    assert!(inventory_with_tool_field("severity", None).is_none());
}

#[test]
fn an_inventory_with_an_undeclared_or_missing_gate_requirement_is_rejected() {
    assert!(inventory_with_tool_field("gateRequirement", Some("something_new")).is_none());
    assert!(inventory_with_tool_field("gateRequirement", None).is_none());
    let gated = inventory_with_tool_field("gateRequirement", Some("human_gate")).expect("parses");
    assert!(
        gated
            .tool("github__search")
            .expect("tool kept")
            .requires_human_gate()
    );
}

#[test]
fn severity_maps_onto_the_two_gate_modifiers() {
    assert!(Severity::Forced.ask_severity().forced);
    assert!(!Severity::Forced.ask_severity().destructive);
    assert!(Severity::Destructive.ask_severity().destructive);
    assert!(!Severity::Destructive.ask_severity().forced);
    assert_eq!(
        Severity::Read.ask_severity(),
        crate::permission::AskSeverity::default()
    );
}

#[test]
fn a_human_gated_server_forces_an_ask_and_attests_approval() {
    let gated = testing::human_gated_tool("srv__tool");
    assert!(gated.requires_human_gate());
    assert!(gated.ask_severity().forced);
    assert_eq!(gated.attestation(), GATE_ATTESTATION_APPROVED);

    let plain = testing::tool_entry("srv__tool", Severity::Read);
    assert!(!plain.requires_human_gate());
    assert!(!plain.ask_severity().forced);
    assert_eq!(plain.attestation(), GATE_ATTESTATION_NOT_REQUIRED);
}

#[test]
fn the_live_inventory_shape_parses_into_definitions_keys_and_pending_servers() {
    let inventory = testing::parse(LIVE_INVENTORY, Arc::new(SystemClock)).expect("parses");
    assert_eq!(inventory.keys(), vec![String::from("github__search")]);
    assert_eq!(inventory.generation_for("github"), "gen-github");
    let definition = &inventory.definitions()[0];
    assert_eq!(definition["type"], json!("function"));
    assert_eq!(definition["function"]["name"], json!("github__search"));
    assert_eq!(definition["function"]["description"], json!("Search"));
    assert_eq!(
        definition["function"]["parameters"]["properties"]["q"]["type"],
        json!("string")
    );
    let pending = inventory.pending_for("jira").expect("jira is pending");
    assert_eq!(
        pending.credential_mode,
        ellmgate_engine_api::mcp::McpCredentialMode::PerUserOauth
    );
}

#[test]
fn a_tool_missing_a_definition_hash_is_dropped_from_the_inventory() {
    let inventory = testing::parse(LIVE_INVENTORY, Arc::new(SystemClock)).expect("parses");
    assert!(inventory.tool("github__nohash").is_none());
    assert_eq!(inventory.definitions().len(), 1);
}

#[test]
fn the_served_inventory_carries_severity_gate_requirement_and_server_name_per_tool() {
    let mut read_tool = testing::tool_entry("github__search", Severity::Read);
    read_tool.server_name = String::from("github");
    let mut destructive_tool = testing::tool_entry("github__delete_repo", Severity::Destructive);
    destructive_tool.server_name = String::from("github");
    destructive_tool.gate_requirement =
        ellmgate_gateway_api::mcp::McpGateRequirementValue::HumanGate;
    let inventory = testing::inventory_with(
        test_clock(1_000),
        1_000,
        300,
        vec![
            ("github__search", read_tool),
            ("github__delete_repo", destructive_tool),
        ],
    );

    let served = crate::mcp_client::testing::served_json(&inventory);
    let tools = served["tools"].as_array().expect("tools is an array");
    assert_eq!(tools.len(), 2);

    let search = tools
        .iter()
        .find(|tool| tool["wireName"] == json!("github__search"))
        .expect("github__search is served");
    assert_eq!(search["serverName"], json!("github"));
    assert_eq!(search["severity"], json!("read"));
    assert_eq!(search["gateRequirement"], json!("none"));

    let delete = tools
        .iter()
        .find(|tool| tool["wireName"] == json!("github__delete_repo"))
        .expect("github__delete_repo is served");
    assert_eq!(delete["serverName"], json!("github"));
    assert_eq!(delete["severity"], json!("destructive"));
    assert_eq!(delete["gateRequirement"], json!("human_gate"));
}

#[test]
fn served_severity_distinguishes_an_explicit_unknown_from_a_forced_one() {
    let never_reported = Severity::Forced;
    let inventory = testing::inventory_with(
        test_clock(1_000),
        1_000,
        300,
        vec![
            (
                "srv__explicitly_unknown",
                testing::tool_entry("srv__explicitly_unknown", Severity::Unknown),
            ),
            (
                "srv__never_reported",
                testing::tool_entry("srv__never_reported", never_reported),
            ),
        ],
    );

    let served = crate::mcp_client::testing::served_json(&inventory);
    let tools = served["tools"].as_array().expect("tools is an array");
    let explicit = tools
        .iter()
        .find(|tool| tool["wireName"] == json!("srv__explicitly_unknown"))
        .expect("the explicitly-unknown tool is served");
    let unreported = tools
        .iter()
        .find(|tool| tool["wireName"] == json!("srv__never_reported"))
        .expect("the never-reported tool is served");

    assert_eq!(explicit["severity"], json!("unknown"));
    assert_eq!(unreported["severity"], json!("forced"));
    assert_ne!(
        explicit["severity"], unreported["severity"],
        "an explicitly unknown severity must read differently from one that was never reported"
    );
}

#[test]
fn a_served_tool_row_carries_only_display_and_policy_fields_nothing_else() {
    let inventory = testing::parse(LIVE_INVENTORY, Arc::new(SystemClock)).expect("parses");
    let served = crate::mcp_client::testing::served_json(&inventory);
    let tools = served["tools"].as_array().expect("tools is an array");
    let row = tools.first().expect("at least one tool is served");
    let keys: BTreeSet<String> = row
        .as_object()
        .expect("a served tool row is an object")
        .keys()
        .cloned()
        .collect();
    assert_eq!(
        keys,
        BTreeSet::from([
            String::from("wireName"),
            String::from("serverName"),
            String::from("severity"),
            String::from("gateRequirement"),
        ]),
        "a served tool row must expose only display/policy metadata"
    );
}

#[test]
fn an_ok_payload_becomes_a_tool_result() {
    let payload = WireCallPayload {
        tool: String::from("github__search"),
        result: String::from("two matches"),
        is_error: false,
        generation_stale: false,
    };
    let result = map_call_payload("github__search", payload);
    assert_eq!(result.title, "github__search");
    assert_eq!(result.output, "two matches");
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "mcp", "isError": false, "inventoryStale": false })
    );
}

#[test]
fn a_tool_reported_error_stays_a_tool_result() {
    let payload = WireCallPayload {
        tool: String::from("github__search"),
        result: String::from("no such issue"),
        is_error: true,
        generation_stale: false,
    };
    let result = map_call_payload("github__search", payload);
    assert_eq!(
        result.metadata_json(),
        json!({ "kind": "mcp", "isError": true, "inventoryStale": false })
    );
}

#[test]
fn a_stale_generation_marks_the_result_rather_than_hiding_a_completed_call() {
    let payload = WireCallPayload {
        tool: String::from("github__search"),
        result: String::from("one match"),
        is_error: false,
        generation_stale: true,
    };
    let result = map_call_payload("github__search", payload);
    assert_eq!(result.output, "one match");
    assert_eq!(result.metadata_json()["inventoryStale"], json!(true));
}

#[test]
fn every_governance_status_maps_to_its_own_typed_failure() {
    assert_eq!(
        failure_from_response(StatusCode::UNAUTHORIZED, Some(CODE_AUTH_REQUIRED), "t").safe_code(),
        CODE_AUTH_REQUIRED
    );
    assert_eq!(
        failure_from_response(StatusCode::FORBIDDEN, Some(CODE_TOOL_DENIED), "t").safe_code(),
        CODE_TOOL_DENIED
    );
    assert_eq!(
        failure_from_response(StatusCode::FORBIDDEN, Some(CODE_DEFINITION_DRIFT), "t").safe_code(),
        CODE_DEFINITION_DRIFT
    );
    assert_eq!(
        failure_from_response(StatusCode::FORBIDDEN, Some(CODE_GATE_REQUIRED), "t").safe_code(),
        CODE_GATE_REQUIRED
    );
    assert_eq!(
        failure_from_response(StatusCode::BAD_GATEWAY, Some(CODE_SERVER_UNAVAILABLE), "t")
            .safe_code(),
        CODE_UNAVAILABLE
    );
    assert_eq!(
        failure_from_response(StatusCode::BAD_GATEWAY, None, "t").safe_code(),
        CODE_UNAVAILABLE
    );
    assert_eq!(
        failure_from_response(StatusCode::TOO_MANY_REQUESTS, None, "t"),
        DispatchFailure::UpstreamError { retryable: true }
    );
    assert_eq!(
        failure_from_response(StatusCode::UNAUTHORIZED, None, "t").safe_code(),
        CODE_AUTH_REQUIRED
    );
    assert_eq!(
        failure_from_response(StatusCode::FORBIDDEN, None, "t").safe_code(),
        CODE_TOOL_DENIED
    );
}

#[test]
fn an_auth_failure_is_enriched_from_the_inventorys_pending_list() {
    let inventory = testing::parse(LIVE_INVENTORY, Arc::new(SystemClock)).expect("parses");
    let tool = ToolEntry {
        server_name: String::from("jira"),
        ..testing::tool_entry("jira__issue", Severity::Read)
    };
    let failure = with_auth_context(
        failure_from_response(
            StatusCode::UNAUTHORIZED,
            Some(CODE_AUTH_REQUIRED),
            "jira__issue",
        ),
        &inventory,
        &tool,
    );
    match failure {
        DispatchFailure::AuthRequired(requirement) => {
            assert_eq!(requirement.server_name, "jira");
            assert_eq!(
                requirement.credential_mode,
                Some(ellmgate_engine_api::mcp::McpCredentialMode::PerUserOauth)
            );
            assert_eq!(
                requirement.reason,
                ellmgate_engine_api::mcp::McpUnavailableReason::UserAuthorizationRequired
            );
        }
        other => panic!("expected an auth requirement, got {other:?}"),
    }
}

#[test]
fn a_traversal_shaped_tool_name_resolves_to_nothing() {
    let inventory = testing::parse(LIVE_INVENTORY, Arc::new(SystemClock)).expect("parses");
    assert!(inventory.tool("../admin").is_none());
    assert!(inventory.tool("github__search/../other").is_none());
}

#[path = "mcp_client_wire_contract_tests.rs"]
mod shared_wire_contract;

fn temp_data_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-mcp-{label}-{}",
        crate::id_mint::uuid_v4()
    ));
    std::fs::create_dir_all(&dir).expect("temp data dir");
    dir
}

#[derive(Clone, Default)]
struct CapturedLog(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut guard) = self.0.lock() {
            guard.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl CapturedLog {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|guard| String::from_utf8_lossy(&guard).into_owned())
            .unwrap_or_default()
    }
}

fn files_containing(root: &FsPath, needle: &str) -> Vec<std::path::PathBuf> {
    let mut hits = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return hits;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            hits.extend(files_containing(&path, needle));
        } else if let Ok(bytes) = std::fs::read(&path)
            && String::from_utf8_lossy(&bytes).contains(needle)
        {
            hits.push(path);
        }
    }
    hits
}

#[tokio::test]
async fn no_mcp_credential_reaches_the_engine() {
    const CANARY: &str = "ghp-CANARY-0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    let data_dir = temp_data_dir("canary");

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let inventory_body = format!(
        r#"{{ "data": {{
            "generation": "gen-canary",
            "policyVersion": "mcp-grant-v1",
            "governanceMode": "enforce",
            "servers": [{{
                "serverName": "github", "gateRequirement": "none", "toolCount": 1,
                "generation": "gen-canary",
                "headers": {{ "Authorization": "Bearer {CANARY}" }},
                "secrets": {{ "GITHUB_TOKEN": "{CANARY}" }},
                "env": {{ "NPM_TOKEN": "{CANARY}" }}
            }}],
            "tools": [{{
                "wireName": "github__search", "policyName": "github__search",
                "serverName": "github", "severity": "read",
                "definitionHash": "hash-canary", "gateRequirement": "none",
                "credential": "{CANARY}",
                "function": {{ "name": "github__search", "description": "Search", "parameters": {{ "type": "object" }} }}
            }}],
            "serversPendingAuthorization": []
        }} }}"#
    );
    let call_body = format!(
        r#"{{ "data": {{"tool":"github__search","policyName":"github__search","result":"one match",
            "isError":false,"generation":"gen-canary","generationStale":false,
            "gate":"not_required","accessToken":"{CANARY}"}} }}"#
    );
    let router = axum::Router::new()
        .route(
            "/api/v1/mcp-inventory",
            axum::routing::get(move || {
                let body = inventory_body.clone();
                async move { ([(header::CONTENT_TYPE, "application/json")], body) }
            }),
        )
        .route(
            "/api/v1/mcp-servers/:server/tool-calls",
            axum::routing::post(move || {
                let body = call_body.clone();
                async move { ([(header::CONTENT_TYPE, "application/json")], body) }
            }),
        );
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);

    let endpoint = crate::gateway::Endpoint {
        base_url: crate::gateway_device::fixture_url(address),
        token: String::from("test-session-token"),
    };
    let client = reqwest::Client::new();
    refresh_inventory_from(&client, &endpoint, true).await;
    let inventory = snapshot();
    assert!(
        inventory.tool("github__search").is_some(),
        "the stub inventory really was consumed, so the sweep below is meaningful"
    );
    let result = mcp_dispatch(
        &client,
        Some(&endpoint),
        &inventory,
        "github__search",
        &json!({ "q": "x" }),
    )
    .await
    .expect("the stub call succeeds");
    drop(guard);
    server.abort();

    assert_eq!(result.output, "one match");
    assert!(
        !format!("{result:?}").contains(CANARY),
        "no credential-shaped field may reach the model"
    );
    assert!(
        !format!("{inventory:?}").contains(CANARY),
        "no credential-shaped field may be cached in the inventory"
    );
    let served = crate::mcp_client::testing::served_json(&inventory).to_string();
    assert!(
        !served.contains(CANARY),
        "no credential-shaped field may be served to a client"
    );
    assert!(
        !captured.text().contains(CANARY),
        "no log line may carry a credential"
    );
    assert_eq!(
        files_containing(&data_dir, CANARY),
        Vec::<std::path::PathBuf>::new(),
        "nothing under the data directory may carry a credential"
    );

    let _ = std::fs::remove_dir_all(&data_dir);
}

#[test]
fn the_served_inventory_says_whether_a_policy_has_ever_loaded() {
    let never = Inventory::empty(test_clock(1_000));
    assert_eq!(
        crate::mcp_client::testing::served_json(&never)["loaded"],
        json!(false)
    );
    let loaded = testing::inventory_with(test_clock(1_000), 1_000, 300, Vec::new());
    assert_eq!(
        crate::mcp_client::testing::served_json(&loaded)["loaded"],
        json!(true)
    );
}

#[test]
fn the_inventory_request_names_the_agents_persona_when_it_has_one() {
    assert_eq!(
        cache::inventory_url("https://gw.test", Some("conformance-mcp-persona")),
        "https://gw.test/api/v1/mcp-inventory?persona=conformance-mcp-persona"
    );
    assert_eq!(
        cache::inventory_url("https://gw.test", Some("ops & on/call")),
        "https://gw.test/api/v1/mcp-inventory?persona=ops%20%26%20on%2Fcall"
    );
    assert_eq!(
        cache::inventory_url("https://gw.test", None),
        "https://gw.test/api/v1/mcp-inventory"
    );
}

#[test]
fn a_tool_call_carries_the_persona_its_inventory_was_listed_for() {
    let tool = testing::tool_entry("srv__tool", Severity::Read);
    let named = dispatch::call_body(&tool, "srv__tool", &json!({}), "gen-1", Some("reviewer"));
    assert_eq!(named.persona.as_deref(), Some("reviewer"));
    let unnamed = dispatch::call_body(&tool, "srv__tool", &json!({}), "gen-1", None);
    assert_eq!(unnamed.persona, None);
}

#[test]
fn an_inventory_serves_only_the_persona_it_was_listed_for() {
    let listed = Inventory {
        persona: Some(String::from("reviewer")),
        ..Inventory::empty(Arc::new(SystemClock))
    };
    assert!(cache::serves_persona(&listed, Some("reviewer")));
    assert!(!cache::serves_persona(&listed, Some("builder")));
    assert!(!cache::serves_persona(&listed, None));
    assert_eq!(listed.persona(), Some("reviewer"));
    assert!(cache::serves_persona(
        &Inventory::empty(Arc::new(SystemClock)),
        None
    ));
}
