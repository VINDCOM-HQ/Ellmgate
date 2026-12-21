use serde_json::{Value, json};

use super::*;

fn definition(tool_set: Option<&[&str]>) -> HarnessDefinition {
    serde_json::from_value(json!({
        "version": 1,
        "toolSet": tool_set.map(|set| set.iter().map(|name| name.to_string()).collect::<Vec<String>>())
    }))
    .unwrap_or_else(|error| panic!("{error}"))
}

fn defs(names: &[&str]) -> Vec<Value> {
    names
        .iter()
        .map(|name| json!({ "type": "function", "function": { "name": name } }))
        .collect()
}

fn origins() -> ToolOrigins {
    ToolOrigins::new(
        [
            (String::from("issues"), String::from("github")),
            (String::from("pages"), String::from("githubpages")),
            (String::from("tickets"), String::from("jira")),
        ],
        [String::from("lookup_policy")],
    )
}

fn kept(definition: Option<&HarnessDefinition>, names: &[&str]) -> Vec<String> {
    narrow(definition, defs(names), &origins())
        .iter()
        .map(|def| tool_name(def).to_string())
        .collect()
}

const ALL: [&str; 7] = [
    "read",
    "bash",
    "edit",
    "issues",
    "pages",
    "tickets",
    "lookup_policy",
];

#[test]
fn no_harness_or_no_tool_set_changes_nothing() {
    assert_eq!(kept(None, &ALL), ALL.to_vec());
    assert_eq!(kept(Some(&definition(None)), &ALL), ALL.to_vec());
}

#[test]
fn exact_names_keep_only_those_tools() {
    let harness = definition(Some(&["read", "tickets"]));
    assert_eq!(kept(Some(&harness), &ALL), vec!["read", "tickets"]);
}

#[test]
fn an_empty_tool_set_offers_nothing() {
    let harness = definition(Some(&[]));
    assert!(kept(Some(&harness), &ALL).is_empty());
}

#[test]
fn an_mcp_pattern_keeps_every_mcp_tool_and_no_native_tool() {
    let harness = definition(Some(&["read", "mcp:*"]));
    assert_eq!(
        kept(Some(&harness), &ALL),
        vec!["read", "issues", "pages", "tickets"]
    );
}

#[test]
fn a_server_pattern_keeps_only_that_server() {
    let harness = definition(Some(&["mcp:github:*"]));
    assert_eq!(kept(Some(&harness), &ALL), vec!["issues"]);
}

#[test]
fn an_extension_pattern_keeps_extension_tools_only() {
    let harness = definition(Some(&["ext:*"]));
    assert_eq!(kept(Some(&harness), &ALL), vec!["lookup_policy"]);
}

#[test]
fn a_qualified_exact_name_keeps_that_tool() {
    let harness = definition(Some(&["mcp:jira:tickets", "ext:lookup_policy"]));
    assert_eq!(kept(Some(&harness), &ALL), vec!["tickets", "lookup_policy"]);
}

#[test]
fn a_pattern_never_matches_a_native_tool_of_the_same_prefix() {
    let harness = definition(Some(&["read:*", "bash:*"]));
    assert!(kept(Some(&harness), &ALL).is_empty());
}

#[test]
fn an_mcp_tool_without_a_known_server_is_not_kept_by_a_pattern() {
    let harness = definition(Some(&["mcp:*"]));
    let unknown = narrow(Some(&harness), defs(&["mystery"]), &ToolOrigins::default());
    assert!(unknown.is_empty());
}

fn passes(delegator: &str, tool: &str) -> bool {
    passed_down_by(
        super::super::for_agent(delegator).as_deref(),
        tool,
        &ToolOrigins::default(),
    )
}

#[test]
fn a_delegators_tool_set_narrows_what_reaches_its_sub_agents() {
    assert!(!passes("security-review", "webfetch"));
    assert!(!passes("security-review", "websearch"));
    assert!(passes("security-review", "read"));
    assert!(passes("security-review", "bash"));
    assert!(!passes("test-writer", "webfetch"));
    assert!(passes("code-review", "webfetch"));
}

#[test]
fn a_delegator_without_a_tool_set_passes_everything_down() {
    for tool in ["webfetch", "edit", "remember", "mcp_tool"] {
        assert!(passes("build", tool), "{tool}");
        assert!(passes("general", tool), "{tool}");
        assert!(passes("custom-without-harness", tool), "{tool}");
    }
}

#[test]
fn questions_always_reach_a_sub_agent() {
    for delegator in ["security-review", "explore", "orchestrator", "plan"] {
        assert!(passes(delegator, "question"), "{delegator}");
        assert!(passes(delegator, "invalid"), "{delegator}");
    }
}

#[test]
fn a_writing_delegator_leaves_file_changes_to_its_writers() {
    for tool in ["edit", "write", "apply_patch", "office_write"] {
        assert!(passes("orchestrator", tool), "{tool}");
    }
    assert!(!passes("orchestrator", "remember"));
    assert!(!passes("security-review", "office_write"));
    assert!(!passes("explore", "edit"));
}
