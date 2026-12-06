use super::{ManagedToolPolicy, PolicyGate, policy_refusal_message};
use crate::admin::{ManagedAgentTool, ManagedToolPolicyRule};
use ellmgate_engine_config::rule_resolution::{POLICY_PARITY_FIXTURE, RuleAction};
use ellmgate_engine_config::tool_argument_key::RuleTarget;
use serde_json::{Value, json};

fn rule(permission: &str, pattern: &str, action: &str) -> ManagedToolPolicyRule {
    ManagedToolPolicyRule {
        permission: permission.to_string(),
        pattern: pattern.to_string(),
        action: action.to_string(),
    }
}

fn tool(name: &str, policy_rules: Vec<ManagedToolPolicyRule>) -> ManagedAgentTool {
    ManagedAgentTool {
        name: name.to_string(),
        description: format!("{name} tool"),
        parameters: json!({ "type": "object" }),
        policy_rules,
    }
}

fn policy(name: &str, rules: Vec<ManagedToolPolicyRule>) -> ManagedToolPolicy {
    ManagedToolPolicy::from_tools(&[tool(name, rules)])
}

fn fetch(url: &str) -> String {
    json!({ "url": url }).to_string()
}

fn refusal(policy: &ManagedToolPolicy, wire_name: &str, arguments: &str) -> Option<String> {
    policy
        .gate(wire_name, arguments)
        .err()
        .map(|error| error.to_string())
}

fn gate(policy: &ManagedToolPolicy, wire_name: &str, arguments: &str) -> Option<PolicyGate> {
    policy.gate(wire_name, arguments).ok()
}

#[test]
fn a_listed_url_is_allowed_and_an_unlisted_one_is_refused_with_the_policy_refusal() {
    let listed = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "deny"),
            rule("webfetch", "https://docs.example.com/*", "allow"),
        ],
    );
    assert_eq!(
        refusal(
            &listed,
            "webfetch",
            &fetch("https://docs.example.com/guide")
        ),
        None
    );
    assert_eq!(
        refusal(&listed, "webfetch", &fetch("https://other.example.com/a")).as_deref(),
        Some("Blocked by your organisation's policy: webfetch is not allowed.")
    );
}

#[test]
fn the_last_rule_that_matches_the_target_decides_as_on_the_engine() {
    let rules = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "allow"),
            rule("webfetch", "https://evil.example/*", "deny"),
        ],
    );
    assert_eq!(
        refusal(&rules, "webfetch", &fetch("https://good.example/")),
        None
    );
    assert_eq!(
        refusal(&rules, "webfetch", &fetch("https://evil.example/a")).as_deref(),
        Some(
            "Blocked by your organisation's policy: webfetch \"https://evil.example/*\" is not allowed."
        )
    );
}

#[test]
fn a_policy_ask_asks_and_says_whether_the_session_may_be_approved() {
    let asked = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "ask"),
            rule("webfetch", "https://docs/*", "allow"),
        ],
    );
    assert_eq!(
        gate(&asked, "webfetch", &fetch("https://docs/a")),
        Some(PolicyGate::Proceed)
    );
    assert_eq!(
        gate(&asked, "webfetch", &fetch("https://elsewhere/")),
        Some(PolicyGate::Ask {
            session_approval: false
        })
    );
    let session = policy("webfetch", vec![rule("webfetch", "*", "ask_allow_session")]);
    assert_eq!(
        gate(&session, "webfetch", &fetch("https://docs/a")),
        Some(PolicyGate::Ask {
            session_approval: true
        })
    );
    let denied = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "ask"),
            rule("webfetch", "https://evil/*", "deny"),
        ],
    );
    assert!(refusal(&denied, "webfetch", &fetch("https://evil/a")).is_some());
}

#[test]
fn the_fingerprint_changes_with_the_rules_and_not_with_their_tool_order() {
    let first = ManagedToolPolicy::from_tools(&[
        tool("webfetch", vec![rule("webfetch", "*", "ask")]),
        tool("websearch", vec![rule("websearch", "*", "allow")]),
    ]);
    let reordered = ManagedToolPolicy::from_tools(&[
        tool("websearch", vec![rule("websearch", "*", "allow")]),
        tool("webfetch", vec![rule("webfetch", "*", "ask")]),
    ]);
    let changed = ManagedToolPolicy::from_tools(&[
        tool("webfetch", vec![rule("webfetch", "*", "ask_allow_session")]),
        tool("websearch", vec![rule("websearch", "*", "allow")]),
    ]);
    assert_eq!(first.fingerprint(), reordered.fingerprint());
    assert_ne!(first.fingerprint(), changed.fingerprint());
}

#[test]
fn a_tool_without_policy_rules_runs_every_call() {
    let open = policy("webfetch", Vec::new());
    assert_eq!(refusal(&open, "webfetch", &fetch("https://any/")), None);
    assert_eq!(refusal(&open, "webfetch", ""), None);
}

#[test]
fn web_search_is_governed_by_the_query_and_task_by_the_sub_agent() {
    let tools = ManagedToolPolicy::from_tools(&[
        tool(
            "websearch",
            vec![
                rule("websearch", "*", "deny"),
                rule("websearch", "ellmgate *", "allow"),
            ],
        ),
        tool(
            "task",
            vec![rule("task", "*", "deny"), rule("task", "explore", "allow")],
        ),
    ]);
    let search = |query: &str| json!({ "query": query }).to_string();
    let delegate = |agent: &str| json!({ "subagent_type": agent, "prompt": "p" }).to_string();
    assert_eq!(refusal(&tools, "websearch", &search("ellmgate docs")), None);
    assert_eq!(refusal(&tools, "websearch", &search("ellmgate")), None);
    assert!(refusal(&tools, "websearch", &search("weather")).is_some());
    assert_eq!(refusal(&tools, "task", &delegate("explore")), None);
    assert!(refusal(&tools, "task", &delegate("general")).is_some());
}

#[test]
fn a_missing_or_malformed_target_is_refused_under_an_allowlist() {
    let listed = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "deny"),
            rule("webfetch", "https://docs/*", "allow"),
        ],
    );
    for arguments in [
        "",
        "not json",
        "[]",
        r#"{"url":42}"#,
        r#"{"url":null}"#,
        "{}",
    ] {
        assert!(
            refusal(&listed, "webfetch", arguments).is_some(),
            "{arguments}"
        );
    }
}

#[test]
fn an_unknown_action_is_treated_as_deny() {
    let odd = policy("webfetch", vec![rule("webfetch", "*", "sometimes")]);
    assert!(refusal(&odd, "webfetch", &fetch("https://docs/a")).is_some());
}

#[test]
fn a_rule_for_another_tool_does_not_govern_the_call() {
    let rules = ManagedToolPolicy::from_tools(&[
        tool("webfetch", vec![rule("web*", "https://docs/*", "allow")]),
        tool("websearch", vec![rule("websearch", "*", "deny")]),
    ]);
    assert_eq!(refusal(&rules, "webfetch", &fetch("https://any/")), None);
    assert!(refusal(&rules, "websearch", r#"{"query":"x"}"#).is_some());
}

#[test]
fn a_backslash_in_the_target_or_the_pattern_is_read_as_a_slash() {
    let rules = policy(
        "webfetch",
        vec![
            rule("webfetch", "*", "deny"),
            rule("webfetch", "https://docs\\a/*", "allow"),
        ],
    );
    assert_eq!(
        refusal(&rules, "webfetch", &fetch("https://docs/a/b")),
        None
    );
    assert_eq!(
        refusal(&rules, "webfetch", &fetch("https:\\\\docs\\a\\b")),
        None
    );
}

#[test]
fn the_refusal_shows_the_rule_on_one_short_line() {
    let long = format!("https://{}/*", "a".repeat(200));
    let shown = policy_refusal_message(&rule("webfetch", &long, "deny"));
    assert!(shown.starts_with("Blocked by your organisation's policy: webfetch \"https://aaa"));
    assert!(shown.ends_with("...\" is not allowed."));
    assert!(shown.chars().count() < 200);
    assert_eq!(
        policy_refusal_message(&rule("web\nfetch", "a\tb", "deny")),
        "Blocked by your organisation's policy: web fetch \"a b\" is not allowed."
    );
}

#[test]
fn every_policy_parity_case_is_the_gateway_decision_on_the_delivered_order() {
    let fixture: Value = serde_json::from_str(POLICY_PARITY_FIXTURE).expect("fixture");
    let cases = fixture["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["tool"].as_str().expect("tool");
        let rules: Vec<ManagedToolPolicyRule> =
            serde_json::from_value(case["rules"].clone()).expect("rules");
        let target = RuleTarget::Text(case["target"].as_str().expect("target").to_string());
        let decided = policy(name, rules).decision(name, &target);
        assert_eq!(
            decided,
            RuleAction::parse(case["engine"].as_str().expect("engine")),
            "{}",
            case["description"]
        );
    }
}
