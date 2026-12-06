use super::cache::store;
use super::wire::parse_inventory;
use super::*;

pub fn inventory_with(
    clock: Arc<dyn Clock>,
    issued_at_ms: u64,
    max_age_seconds: u64,
    tools: Vec<(&str, ToolEntry)>,
) -> Inventory {
    let mut inventory = Inventory::empty(clock);
    inventory.generation = String::from("gen-test");
    inventory.issued_at_ms = issued_at_ms;
    inventory.max_age_seconds = max_age_seconds;
    inventory.loaded = true;
    for (wire_name, entry) in tools {
        inventory.servers.insert(
            entry.server_name.clone(),
            ServerEntry {
                server_name: entry.server_name.clone(),
                gate_requirement: entry.gate_requirement,
                tool_count: 1,
                generation: String::from("gen-test"),
            },
        );
        inventory.tools.insert(wire_name.to_string(), entry);
    }
    inventory
}

pub fn tool_entry(wire_name: &str, severity: Severity) -> ToolEntry {
    ToolEntry {
        server_name: String::from("srv"),
        policy_name: format!("srv__{wire_name}"),
        definition: json!({
            "type": "function",
            "function": { "name": wire_name, "description": "", "parameters": { "type": "object" } }
        }),
        definition_hash: "0".repeat(64),
        severity,
        gate_requirement: ellmgate_gateway_api::mcp::McpGateRequirementValue::None,
    }
}

pub fn human_gated_tool(wire_name: &str) -> ToolEntry {
    ToolEntry {
        gate_requirement: ellmgate_gateway_api::mcp::McpGateRequirementValue::HumanGate,
        ..tool_entry(wire_name, Severity::Read)
    }
}

pub fn parse(payload: &[u8], clock: Arc<dyn Clock>) -> Option<Inventory> {
    let enveloped = [b"{\"data\":".as_slice(), payload, b"}".as_slice()].concat();
    parse_inventory(&enveloped, None, clock)
}

pub fn install(inventory: Inventory) {
    store(inventory);
}

pub fn served_json(inventory: &Inventory) -> Value {
    serde_json::to_value(super::routes::inventory_view(inventory)).unwrap_or(Value::Null)
}
