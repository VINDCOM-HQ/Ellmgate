use ellmgate_gateway_api::mcp::{McpGateRequirementValue, McpToolSeverity};

use super::*;

#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireInventory {
    #[serde(default)]
    generation: String,
    #[serde(default)]
    policy_version: String,
    #[serde(default)]
    governance_mode: Option<ellmgate_engine_api::mcp::McpGovernanceMode>,
    #[serde(default)]
    servers: Vec<WireServer>,
    #[serde(default)]
    tools: Vec<WireTool>,
    #[serde(default)]
    servers_pending_authorization: Vec<WirePendingServer>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireServer {
    #[serde(default)]
    server_name: String,
    gate_requirement: McpGateRequirementValue,
    #[serde(default)]
    tool_count: u64,
    #[serde(default)]
    generation: String,
}

#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WirePendingServer {
    #[serde(default)]
    server_name: String,
    #[serde(default)]
    credential_mode: Option<ellmgate_engine_api::mcp::McpCredentialMode>,
    #[serde(default)]
    reason: Option<ellmgate_engine_api::mcp::McpUnavailableReason>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireTool {
    #[serde(default)]
    wire_name: String,
    #[serde(default)]
    policy_name: String,
    #[serde(default)]
    server_name: String,
    severity: McpToolSeverity,
    #[serde(default)]
    definition_hash: String,
    gate_requirement: McpGateRequirementValue,
    #[serde(default)]
    function: WireFunction,
}

#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireFunction {
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    parameters: Value,
}

fn tool_definition(function: &WireFunction, wire_name: &str) -> Value {
    let name = if function.name.is_empty() {
        wire_name
    } else {
        function.name.as_str()
    };
    let parameters = if function.parameters.is_object() {
        function.parameters.clone()
    } else {
        json!({ "type": "object", "properties": {}, "additionalProperties": false })
    };
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": function.description.clone().unwrap_or_default(),
            "parameters": parameters,
        }
    })
}

pub(super) fn parse_inventory(
    body: &[u8],
    etag: Option<String>,
    clock: Arc<dyn Clock>,
) -> Option<Inventory> {
    let wire = serde_json::from_slice::<ellmgate_gateway_api::common::Data<WireInventory>>(body)
        .ok()?
        .data;
    let mut servers = BTreeMap::new();
    for server in wire.servers {
        if server.server_name.is_empty() {
            continue;
        }
        servers.insert(
            server.server_name.clone(),
            ServerEntry {
                server_name: server.server_name,
                gate_requirement: server.gate_requirement,
                tool_count: server.tool_count,
                generation: server.generation,
            },
        );
    }
    let mut tools = BTreeMap::new();
    for tool in wire.tools {
        if tool.wire_name.is_empty() || tool.definition_hash.is_empty() {
            continue;
        }
        if tool.server_name.is_empty() {
            continue;
        }
        let definition = tool_definition(&tool.function, &tool.wire_name);
        tools.insert(
            tool.wire_name.clone(),
            ToolEntry {
                server_name: tool.server_name,
                policy_name: tool.policy_name,
                definition,
                definition_hash: tool.definition_hash,
                severity: Severity::from(tool.severity),
                gate_requirement: tool.gate_requirement,
            },
        );
    }
    let pending = wire
        .servers_pending_authorization
        .into_iter()
        .filter(|entry| !entry.server_name.is_empty())
        .filter_map(|entry| {
            Some(PendingServer {
                server_name: entry.server_name,
                credential_mode: entry.credential_mode?,
                reason: entry.reason?,
            })
        })
        .collect();
    Some(Inventory {
        generation: wire.generation,
        policy_version: wire.policy_version,
        governance_mode: wire.governance_mode,
        issued_at_ms: clock.now_ms(),
        max_age_seconds: DEFAULT_MAX_AGE_SECONDS,
        servers,
        tools,
        pending,
        etag,
        loaded: true,
        refresh_problem: None,
        persona: None,
        clock,
    })
}
