use axum::extract::State;
use ellmgate_engine_api::mcp::{
    McpInventory, McpPendingAuthorization, McpResourceInfo, McpServerProblem, McpServerProblemCode,
    McpServerState, McpServerSummary,
};

use super::*;
use crate::api_v1::body::{Body, data_body};

fn summary(server_name: &str, entry: &Value) -> McpServerSummary {
    McpServerSummary {
        server_name: server_name.to_string(),
        tool_count: entry.get("toolCount").and_then(Value::as_u64),
        gate_requirement: entry
            .get("gateRequirement")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

fn server_state(server_name: &str, entry: &Value) -> McpServerState {
    let summary = summary(server_name, entry);
    match entry.get("status").and_then(Value::as_str) {
        Some("needs_auth") => McpServerState::NeedsAuthorization(summary),
        Some("failed") => McpServerState::Failed(McpServerProblem {
            server_name: summary.server_name,
            tool_count: summary.tool_count,
            gate_requirement: summary.gate_requirement,
            code: McpServerProblemCode::McpServerUnavailable,
        }),
        _ => McpServerState::Connected(summary),
    }
}

fn server_states(inventory: &Inventory) -> Vec<McpServerState> {
    inventory
        .status_map()
        .iter()
        .map(|(name, entry)| server_state(name, entry))
        .collect()
}

pub async fn status(State(state): State<AppState>) -> Body<Vec<McpServerState>> {
    refresh_inventory(&state.client, false).await;
    data_body(server_states(&snapshot()))
}

pub(super) fn inventory_view(inventory: &Inventory) -> McpInventory {
    McpInventory {
        generation: inventory.generation.parse().unwrap_or(0),
        policy_version: Some(inventory.policy_version.clone()).filter(|value| !value.is_empty()),
        governance_mode: inventory.governance_mode,
        issued_at: (inventory.issued_at_ms > 0)
            .then(|| ellmgate_engine_api::Timestamp::from_millis(inventory.issued_at_ms)),
        max_age_seconds: Some(inventory.max_age_seconds),
        age_ms: Some(inventory.age_ms()),
        stale: inventory.is_stale(),
        loaded: inventory.loaded,
        refresh_problem: inventory.refresh_problem,
        servers: server_states(inventory),
        tools: inventory.inventory_tools(),
        servers_pending_authorization: inventory
            .pending
            .iter()
            .map(|pending| McpPendingAuthorization {
                server_name: pending.server_name.clone(),
                credential_mode: pending.credential_mode,
                reason: pending.reason,
            })
            .collect(),
    }
}

pub async fn inventory(State(state): State<AppState>) -> Body<McpInventory> {
    refresh_inventory(&state.client, false).await;
    data_body(inventory_view(&snapshot()))
}

pub async fn resources() -> Body<Vec<McpResourceInfo>> {
    data_body(Vec::new())
}
