use super::*;
use crate::mcp::authorisation::McpAuthorizationRefusal;
use crate::mcp::revocation::McpRevocationRefusal;
use crate::mcp::{McpInventory, McpRow, McpState, McpTone};
use ellmgate_tui_core::config::{AuthConfig, IdpType};
use serde_json::json;

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn inventory_json(stale: bool) -> serde_json::Value {
    json!({
        "generation": 1,
        "policyVersion": "mcp-grant-v1",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "ageMs": if stale { 420_000 } else { 42 },
        "stale": stale,
        "loaded": true,
        "servers": [
            { "serverName": "context7", "status": "connected", "toolCount": 1, "gateRequirement": "none" },
            { "serverName": "jira", "status": "needs_authorization", "toolCount": 0 }
        ],
        "tools": [{ "wireName": "context7__resolve", "serverName": "context7", "severity": "read", "gateRequirement": "none" }],
        "serversPendingAuthorization": [
            { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
        ]
    })
}

fn authorised_json() -> serde_json::Value {
    json!({
        "generation": 2,
        "policyVersion": "mcp-grant-v1",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "ageMs": 12,
        "stale": false,
        "servers": [
            {
                "serverName": "context7",
                "status": "connected",
                "toolCount": 1,
                "gateRequirement": "none"
            },
            {
                "serverName": "jira",
                "status": "connected",
                "toolCount": 4,
                "gateRequirement": "none"
            }
        ],
        "tools": [
            { "wireName": "context7__resolve", "serverName": "context7", "severity": "read", "gateRequirement": "none" }
        ],
        "serversPendingAuthorization": [],
        "loaded": true
    })
}

fn loaded(stale: bool) -> AppState {
    let mut app = AppState::new();
    app.auth_config = Some(AuthConfig {
        admin_console_url: String::from("https://console.example"),
        idp_type: IdpType::Oidc,
        client_id: String::new(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: String::new(),
        token_exchange: None,
    });
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(stale)),
    )));
    app
}

fn inventory_loads_over(app: &mut AppState, ticks: u32) -> usize {
    let mut loads = 0;
    for _ in 0..ticks {
        if matches!(app.apply(AppEvent::Tick), Some(Effect::LoadMcpInventory)) {
            loads += 1;
        }
    }
    loads
}

fn watching(expires_in_ms: u64) -> AppState {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms,
    });
    app
}

fn excluded_json() -> serde_json::Value {
    let mut value = inventory_json(false);
    value["serversPendingAuthorization"] = json!([
        { "serverName": "jira", "credentialMode": "tenant_shared", "reason": "excluded_by_governance" }
    ]);
    value
}

fn withheld_json() -> serde_json::Value {
    let mut value = authorised_json();
    value["servers"][1]["status"] = json!("disabled");
    value
}

mod part_1;
mod part_2;
