use serde_json::json;

use super::{
    CONTRACT_TEXT, ToolEffect, ToolKind, contract, default_action, default_rule, mcp_effect, parse,
    plugin_effect, with_default,
};
use crate::mcp_client::Severity;

const EFFECTS: [ToolEffect; 4] = [
    ToolEffect::Read,
    ToolEffect::Unknown,
    ToolEffect::Change,
    ToolEffect::Forced,
];

#[test]
fn the_shared_default_table_parses() {
    assert!(parse(CONTRACT_TEXT).is_some());
    assert!(contract().is_some());
}

#[test]
fn the_engine_reads_the_owner_defaults_for_mcp_and_plugin_tools() {
    assert_eq!(default_action(ToolKind::Mcp, ToolEffect::Read), "allow");
    assert_eq!(default_action(ToolKind::Mcp, ToolEffect::Unknown), "ask");
    assert_eq!(
        default_action(ToolKind::Mcp, ToolEffect::Change),
        "ask_every_time"
    );
    assert_eq!(
        default_action(ToolKind::Mcp, ToolEffect::Forced),
        "ask_every_time"
    );
    assert_eq!(default_action(ToolKind::Plugin, ToolEffect::Read), "allow");
    for effect in [ToolEffect::Unknown, ToolEffect::Change, ToolEffect::Forced] {
        assert_eq!(
            default_action(ToolKind::Plugin, effect),
            "ask_every_time",
            "{}",
            effect.id()
        );
    }
}

#[test]
fn every_mcp_and_plugin_effect_has_an_entry_in_the_shared_table() {
    let Some(contract) = contract() else {
        panic!("the shared default table does not parse");
    };
    for kind in [ToolKind::Mcp, ToolKind::Plugin] {
        for effect in EFFECTS {
            let entry = contract
                .defaults
                .iter()
                .find(|entry| entry.kind == kind.id() && entry.effect == effect.id());
            assert!(entry.is_some(), "{} {}", kind.id(), effect.id());
            assert_eq!(
                entry.map(|entry| entry.action.as_str()),
                Some(default_action(kind, effect))
            );
        }
    }
}

#[test]
fn the_effect_of_an_mcp_tool_follows_the_gateway() {
    assert_eq!(mcp_effect(Severity::Read, false, false), ToolEffect::Read);
    assert_eq!(
        mcp_effect(Severity::Unknown, false, false),
        ToolEffect::Unknown
    );
    assert_eq!(
        mcp_effect(Severity::Destructive, false, false),
        ToolEffect::Change
    );
    assert_eq!(
        mcp_effect(Severity::Forced, false, false),
        ToolEffect::Forced
    );
    assert_eq!(mcp_effect(Severity::Read, true, false), ToolEffect::Forced);
    assert_eq!(
        mcp_effect(Severity::Destructive, false, true),
        ToolEffect::Read
    );
    assert_eq!(plugin_effect(true), ToolEffect::Read);
    assert_eq!(plugin_effect(false), ToolEffect::Unknown);
}

#[test]
fn the_default_is_the_first_rule_so_any_matching_rule_overrides_it() {
    let custom = json!({ "permission": "lookup", "pattern": "*", "action": "deny" });
    let ruleset = with_default(
        std::slice::from_ref(&custom),
        default_rule("lookup", ToolKind::Mcp, ToolEffect::Read),
    );
    assert_eq!(
        ruleset,
        vec![
            json!({ "permission": "lookup", "pattern": "*", "action": "allow" }),
            custom
        ]
    );
}
