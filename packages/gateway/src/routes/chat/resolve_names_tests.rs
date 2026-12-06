use super::{
    DECLARATIVE_PLUGIN_NAMES, MAX_RESOLVE_NAME_CHARS, MCP_SERVER_NAMES, ResolveNameList,
    SKILL_NAMES, validated_resolve_names,
};
use crate::error::GatewayError;

fn names(count: usize) -> Vec<String> {
    (0..count).map(|index| format!("name-{index}")).collect()
}

fn refusal(names: &[String], list: ResolveNameList) -> (String, Option<String>) {
    match validated_resolve_names(names, list) {
        Err(GatewayError::BadRequest(info)) => (info.detail, info.param),
        other => panic!("expected a bad request, got {other:?}"),
    }
}

#[test]
fn the_console_limits_are_mirrored_for_every_resolved_list() {
    assert_eq!(MCP_SERVER_NAMES.max, 25);
    assert_eq!(SKILL_NAMES.max, 64);
    assert_eq!(DECLARATIVE_PLUGIN_NAMES.max, 16);
    assert_eq!(MAX_RESOLVE_NAME_CHARS, 128);
}

#[test]
fn duplicate_names_are_collapsed_in_first_seen_order() {
    let requested = vec![
        String::from("github"),
        String::from("context7"),
        String::from("github"),
        String::from("jira"),
        String::from("context7"),
    ];
    assert_eq!(
        validated_resolve_names(&requested, MCP_SERVER_NAMES).ok(),
        Some(vec![
            String::from("github"),
            String::from("context7"),
            String::from("jira"),
        ])
    );
}

#[test]
fn exactly_the_limit_is_accepted() {
    let requested = names(25);
    assert_eq!(
        validated_resolve_names(&requested, MCP_SERVER_NAMES).ok(),
        Some(requested)
    );
}

#[test]
fn more_mcp_servers_than_the_console_resolves_refuses_the_turn() {
    let (detail, param) = refusal(&names(26), MCP_SERVER_NAMES);
    assert_eq!(detail, "Too many MCP servers requested: at most 25");
    assert_eq!(param.as_deref(), Some("mcp_names"));
}

#[test]
fn duplicates_do_not_count_towards_the_limit() {
    let mut requested = names(25);
    requested.extend(names(25));
    assert_eq!(
        validated_resolve_names(&requested, MCP_SERVER_NAMES)
            .map(|n| n.len())
            .ok(),
        Some(25)
    );
}

#[test]
fn too_many_skills_or_plugins_are_refused_with_their_own_limit() {
    let (skills, skill_param) = refusal(&names(65), SKILL_NAMES);
    assert_eq!(skills, "Too many skills requested: at most 64");
    assert_eq!(skill_param.as_deref(), Some("skill_names"));
    let (plugins, plugin_param) = refusal(&names(17), DECLARATIVE_PLUGIN_NAMES);
    assert_eq!(
        plugins,
        "Too many declarative plugins requested: at most 16"
    );
    assert_eq!(plugin_param.as_deref(), Some("declarative_plugin_names"));
    assert!(validated_resolve_names(&names(64), SKILL_NAMES).is_ok());
    assert!(validated_resolve_names(&names(16), DECLARATIVE_PLUGIN_NAMES).is_ok());
}

#[test]
fn an_empty_name_is_refused() {
    let requested = vec![String::from("github"), String::new()];
    let (detail, param) = refusal(&requested, MCP_SERVER_NAMES);
    assert_eq!(
        detail,
        "Invalid MCP server name: names must be 1 to 128 characters"
    );
    assert_eq!(param.as_deref(), Some("mcp_names"));
}

#[test]
fn a_name_longer_than_the_console_accepts_is_refused() {
    let (detail, _) = refusal(&["s".repeat(129)], SKILL_NAMES);
    assert_eq!(
        detail,
        "Invalid skill name: names must be 1 to 128 characters"
    );
    assert!(validated_resolve_names(&["s".repeat(128)], SKILL_NAMES).is_ok());
}

#[test]
fn name_length_is_measured_in_utf16_units_like_the_console() {
    let astral = "\u{1F600}".repeat(64);
    assert!(
        validated_resolve_names(std::slice::from_ref(&astral), DECLARATIVE_PLUGIN_NAMES).is_ok()
    );
    let over = format!("{astral}a");
    let (detail, _) = refusal(&[over], DECLARATIVE_PLUGIN_NAMES);
    assert_eq!(
        detail,
        "Invalid declarative plugin name: names must be 1 to 128 characters"
    );
}

#[test]
fn an_empty_list_stays_empty() {
    assert_eq!(
        validated_resolve_names(&[], SKILL_NAMES).ok(),
        Some(Vec::new())
    );
}

#[test]
fn every_resolved_list_is_validated_before_the_console_is_asked() {
    let prepare = include_str!("prepare.rs");
    for (validated, resolve) in [
        (
            "validated_resolve_names(&body.skill_names, SKILL_NAMES)",
            ".resolve_skills(authed.tenant(), &skill_names)",
        ),
        (
            "validated_resolve_names(\n        &mcp_allowlists::effective_mcp_server_names(",
            ".resolve_mcp_servers(authed.tenant(), &activated_mcp_names)",
        ),
        (
            "validated_resolve_names(&body.declarative_plugin_names, DECLARATIVE_PLUGIN_NAMES)",
            ".resolve_declarative_plugins(authed.tenant(), &declarative_plugin_names)",
        ),
    ] {
        let check = prepare
            .find(validated)
            .unwrap_or_else(|| panic!("missing validation: {validated}"));
        let call = prepare
            .find(resolve)
            .unwrap_or_else(|| panic!("missing resolve: {resolve}"));
        assert!(check < call, "{resolve} must follow {validated}");
    }
    let policy = prepare
        .find("let selected = super::persona_model::entitled_turn_model(")
        .unwrap_or_else(|| panic!("policy gate"));
    let persona = prepare
        .find("super::system_context::resolve_persona(")
        .unwrap_or_else(|| panic!("persona lookup"));
    let first_check = prepare
        .find("validated_resolve_names(")
        .unwrap_or_else(|| panic!("validation"));
    assert!(
        first_check < persona && first_check < policy,
        "an over-long list is refused before any console round trip"
    );
}
