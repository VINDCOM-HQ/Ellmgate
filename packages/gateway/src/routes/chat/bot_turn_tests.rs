use axum::http::HeaderMap;
use gateway_core::bot_delegation::Delegation;
use serde_json::{Value, json};

use crate::routes::compat::{self, WireMode};

fn bot() -> Delegation {
    crate::test_support::delegation::delegation(&["recall"], &["docs"])
        .unwrap_or_else(|| panic!("delegation fixture"))
}

fn native(extra: Value) -> Value {
    let mut body = json!({
        "model": "gpt-x",
        "messages": [{ "role": "user", "content": "hi" }],
    });
    if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        body.extend(extra.clone());
    }
    body
}

fn gate(mode: WireMode, raw: Value) -> bool {
    let headers = HeaderMap::new();
    let body = match mode {
        WireMode::Responses => compat::parse_responses_body(&headers, raw).map(|(body, _)| body),
        WireMode::Native => compat::parse_native_turn(uuid::Uuid::now_v7(), raw),
        WireMode::OpenAi => compat::parse_chat_body(mode, &headers, raw).map(|(body, _, _)| body),
    }
    .unwrap_or_else(|error| panic!("{error:?}"));
    crate::delegation_scope::refuse_turn_tools(
        Some(&bot()),
        &body.mcp_names,
        &body.declarative_plugin_names,
    )
    .is_ok()
}

#[test]
fn native_chat_admits_only_granted_mcp_servers_and_no_declarative_plugins() {
    assert!(gate(
        WireMode::Native,
        native(json!({ "mcpNames": ["docs"] }))
    ));
    assert!(!gate(
        WireMode::Native,
        native(json!({ "mcpNames": ["docs", "private"] }))
    ));
    assert!(!gate(
        WireMode::Native,
        native(json!({ "declarativePluginNames": ["jira"] }))
    ));
}

#[test]
fn chat_completions_and_responses_carry_no_server_side_tool_selection() {
    let completions =
        json!({ "model": "gpt-x", "messages": [{ "role": "user", "content": "hi" }] });
    assert!(gate(WireMode::OpenAi, completions));
    let responses = json!({ "model": "gpt-x", "input": "hi" });
    assert!(gate(WireMode::Responses, responses));
}

fn prepare_body() -> &'static str {
    include_str!("prepare.rs")
        .split("pub(crate) async fn prepare_start_stream_params(")
        .nth(1)
        .unwrap_or_else(|| panic!("prepare body"))
}

#[test]
fn every_surface_checks_the_bot_grant_before_any_tool_or_session_work() {
    let body = prepare_body();
    let refuse = body
        .find("crate::delegation_scope::refuse_turn_tools(")
        .unwrap_or_else(|| panic!("tool gate"));
    for later in [
        "ensure_session_provisioned(",
        ".resolve_mcp_servers(",
        ".resolve_declarative_plugins(",
        "AgentToolRegistry::build(",
    ] {
        let at = body.find(later).unwrap_or_else(|| panic!("{later}"));
        assert!(refuse < at, "{later}");
    }
}

#[test]
fn resolved_servers_are_rechecked_for_a_per_user_credential() {
    let body = prepare_body();
    let resolve = body
        .find(".resolve_mcp_servers(")
        .unwrap_or_else(|| panic!("resolve"));
    let recheck = body
        .find("crate::delegation_scope::shared_credentials_only(")
        .unwrap_or_else(|| panic!("recheck"));
    let checked: String = body[recheck..]
        .split(") =>")
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .collect();
    assert!(
        checked.ends_with("(authed.delegation(),&resolved,"),
        "{checked}"
    );
    let registry = body
        .find("McpRegistry::from_resolved(resolved)")
        .unwrap_or_else(|| panic!("registry"));
    assert!(resolve < recheck && recheck < registry);
}
