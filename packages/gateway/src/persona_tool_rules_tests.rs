use super::{PersonaToolRules, ToolVerdict, arg_shape_key};
use crate::admin::{PermissionRule, PersonaPermissions};
use ellmgate_engine_config::tool_argument_key::PARITY_FIXTURE;
use std::collections::BTreeMap;

fn action(value: &str) -> PermissionRule {
    PermissionRule::Action(value.to_string())
}

fn patterns(entries: &[(&str, &str)]) -> PermissionRule {
    PermissionRule::Patterns(
        entries
            .iter()
            .map(|(pattern, action)| ((*pattern).to_string(), (*action).to_string()))
            .collect::<BTreeMap<_, _>>(),
    )
}

fn rules(entries: Vec<(&str, PermissionRule)>) -> PersonaToolRules {
    let permission: PersonaPermissions = entries
        .into_iter()
        .map(|(key, rule)| (key.to_string(), rule))
        .collect();
    PersonaToolRules::from_permissions(&permission)
}

#[test]
fn a_blanket_deny_denies_every_mcp_tool() {
    let persona = rules(vec![("*", action("deny"))]);
    assert!(persona.denies("lookup_find", r#"{"query":"x"}"#));
    assert!(persona.denies("github__delete_repo", ""));
}

#[test]
fn a_tool_deny_denies_only_that_tool() {
    let persona = rules(vec![("lookup_find", action("deny"))]);
    assert!(persona.denies("lookup_find", "{}"));
    assert!(!persona.denies("lookup_list", "{}"));
}

#[test]
fn a_tool_glob_deny_denies_the_tools_it_matches() {
    let persona = rules(vec![("lookup_*", action("deny"))]);
    assert!(persona.denies("lookup_find", "{}"));
    assert!(!persona.denies("notes_find", "{}"));
}

#[test]
fn a_later_allow_for_one_tool_overrides_the_blanket_deny_as_on_the_engine() {
    let persona = rules(vec![
        ("*", action("deny")),
        ("lookup_find", action("allow")),
    ]);
    assert!(!persona.denies("lookup_find", "{}"));
    assert!(persona.denies("lookup_list", "{}"));
}

#[test]
fn the_exact_tool_name_beats_the_tool_glob_whatever_the_action() {
    let narrower = rules(vec![
        ("lookup_*", action("allow")),
        ("lookup_find", action("deny")),
    ]);
    assert!(narrower.denies("lookup_find", "{}"));
    assert!(!narrower.denies("lookup_list", "{}"));
    let wider = rules(vec![
        ("lookup_*", action("deny")),
        ("lookup_find", action("ask")),
    ]);
    assert_eq!(
        wider.verdict("lookup_find", "{}"),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(wider.verdict("lookup_list", "{}"), ToolVerdict::Deny);
}

#[test]
fn the_more_specific_key_decides_whatever_the_stored_order() {
    let persona = rules(vec![("lookup_find", action("allow")), ("*", action("ask"))]);
    assert_eq!(persona.verdict("lookup_find", "{}"), ToolVerdict::Allow);
    assert_eq!(
        persona.verdict("lookup_list", "{}"),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    let narrower = rules(vec![
        ("lookup_*", action("allow")),
        ("lookup_find", action("ask_allow_session")),
    ]);
    assert_eq!(
        narrower.verdict("lookup_find", "{}"),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(narrower.verdict("lookup_list", "{}"), ToolVerdict::Allow);
}

#[test]
fn a_pattern_rule_denies_only_calls_whose_arguments_match() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("lookup_find(query=secret*)", "deny")]),
    )]);
    assert!(persona.denies("lookup_find", r#"{"query":"secret plans","timeout":5}"#));
    assert!(!persona.denies("lookup_find", r#"{"query":"weather"}"#));
}

#[test]
fn allow_ask_and_no_rule_leave_the_call_to_the_other_gates() {
    for value in ["allow", "ask", "ask_allow_session"] {
        let persona = rules(vec![("*", action(value))]);
        assert!(!persona.denies("lookup_find", "{}"), "{value}");
    }
    assert!(!rules(Vec::new()).denies("lookup_find", "{}"));
}

#[test]
fn unreadable_arguments_are_matched_as_a_call_with_no_arguments() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("lookup_find()", "deny")]),
    )]);
    assert!(persona.denies("lookup_find", "not json"));
    assert!(persona.denies("lookup_find", ""));
}

#[test]
fn the_argument_shape_matches_the_engine_key() {
    let args = serde_json::json!({
        "path": "/tmp/x",
        "recursive": true,
        "timeout": 5000,
        "limit": 10,
        "filters": ["a"],
        "options": {"deep": true},
        "cursor": "abc",
        "ignored": null,
        "glob": "src/*.rs",
    });
    assert_eq!(
        arg_shape_key("list_files", &args),
        "list_files(filters:array;glob=src/%2A.rs;limit=10;options:object;path=/tmp/x;recursive=true)"
    );
}

#[test]
fn every_shared_parity_key_is_the_gateway_key() {
    let fixture: serde_json::Value = serde_json::from_str(PARITY_FIXTURE).expect("fixture");
    let cases = fixture["keys"].as_array().expect("keys");
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            arg_shape_key(case["tool"].as_str().expect("tool"), &case["arguments"]),
            case["key"].as_str().expect("key"),
            "{}",
            case["description"]
        );
    }
}

#[test]
fn a_forged_argument_value_does_not_reach_a_narrower_allow() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[
            ("*", "ask"),
            ("lookup_find(mode=read;path=docs/*)", "allow"),
        ]),
    )]);
    assert_eq!(
        persona.verdict(
            "lookup_find",
            r#"{"mode":"read;path=docs/x","path":"/etc/passwd"}"#
        ),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(
        persona.verdict("lookup_find", r#"{"mode":"read","path":"docs/x"}"#),
        ToolVerdict::Allow
    );
}

#[test]
fn a_star_in_an_allow_pattern_does_not_cross_into_another_field() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("*", "ask"), ("lookup_find(path=docs/*)", "allow")]),
    )]);
    assert_eq!(
        persona.verdict("lookup_find", r#"{"path":"docs/a","purge":true}"#),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(
        persona.verdict("lookup_find", r#"{"path":"docs/a"}"#),
        ToolVerdict::Allow
    );
}

#[test]
fn a_double_star_deny_pattern_matches_whatever_other_fields_are_sent() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("lookup_find(**q=secret**)", "deny")]),
    )]);
    assert!(persona.denies("lookup_find", r#"{"a":1,"q":"secret-plans","z":2}"#));
    assert!(!persona.denies("lookup_find", r#"{"a":1,"q":"weather"}"#));
}

#[test]
fn the_managed_web_tools_match_their_url_and_query_as_on_the_engine() {
    let persona = rules(vec![
        (
            "webfetch",
            patterns(&[
                ("*", "ask"),
                ("https://docs.example.com/*", "allow"),
                ("https://evil.example.com/*", "deny"),
            ]),
        ),
        (
            "websearch",
            patterns(&[("*", "allow"), ("*secret*", "ask")]),
        ),
    ]);
    assert_eq!(
        persona.verdict("webfetch", r#"{"url":"https://docs.example.com/a/b"}"#),
        ToolVerdict::Allow
    );
    assert_eq!(
        persona.verdict("webfetch", r#"{"url":"https://evil.example.com/a"}"#),
        ToolVerdict::Deny
    );
    assert_eq!(
        persona.verdict("webfetch", r#"{"url":"https://other.example.com/a"}"#),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(
        persona.verdict("websearch", r#"{"query":"the secret plans"}"#),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(
        persona.verdict("websearch", r#"{"query":"weather"}"#),
        ToolVerdict::Allow
    );
}

#[test]
fn the_task_tool_matches_the_sub_agent_it_runs_as_on_the_engine() {
    let persona = rules(vec![(
        "task",
        patterns(&[("*", "allow"), ("reviewer", "deny")]),
    )]);
    assert!(persona.denies("task", r#"{"subagent_type":"reviewer","description":"x"}"#));
    assert!(!persona.denies("task", r#"{"subagent_type":"writer","description":"x"}"#));
}

#[test]
fn an_ask_rule_offers_the_session_and_ask_every_time_never_does() {
    let persona = rules(vec![("lookup_find", action("ask_every_time"))]);
    assert_eq!(
        persona.verdict("lookup_find", "{}"),
        ToolVerdict::Ask {
            session_approval: false
        }
    );
    let persona = rules(vec![("lookup_find", action("ask"))]);
    assert_eq!(
        persona.verdict("lookup_find", "{}"),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    let persona = rules(vec![("lookup_*", action("ask_allow_session"))]);
    assert_eq!(
        persona.verdict("lookup_find", "{}"),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
}

#[test]
fn allow_deny_and_no_rule_give_their_own_verdicts() {
    assert_eq!(
        rules(vec![("*", action("allow"))]).verdict("lookup_find", "{}"),
        ToolVerdict::Allow
    );
    assert_eq!(
        rules(vec![("*", action("deny"))]).verdict("lookup_find", "{}"),
        ToolVerdict::Deny
    );
    assert_eq!(
        rules(Vec::new()).verdict("lookup_find", "{}"),
        ToolVerdict::Allow
    );
}

#[test]
fn an_unknown_action_fails_closed_as_a_deny() {
    assert_eq!(
        rules(vec![("lookup_find", action("maybe"))]).verdict("lookup_find", "{}"),
        ToolVerdict::Deny
    );
}

#[test]
fn a_pattern_ask_rule_asks_only_for_matching_arguments() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("*", "allow"), ("lookup_find(q=secret*)", "ask")]),
    )]);
    assert_eq!(
        persona.verdict("lookup_find", r#"{"q":"secret-plan"}"#),
        ToolVerdict::Ask {
            session_approval: true
        }
    );
    assert_eq!(
        persona.verdict("lookup_find", r#"{"q":"weather"}"#),
        ToolVerdict::Allow
    );
}

#[test]
fn the_fingerprint_changes_with_any_rule_and_not_with_map_order() {
    let first = rules(vec![("*", action("deny")), ("lookup_find", action("ask"))]);
    let same = rules(vec![("lookup_find", action("ask")), ("*", action("deny"))]);
    let changed = rules(vec![
        ("*", action("deny")),
        ("lookup_find", action("ask_allow_session")),
    ]);
    assert_eq!(first.fingerprint(), same.fingerprint());
    assert_ne!(first.fingerprint(), changed.fingerprint());
    assert_eq!(first.fingerprint().len(), 64);
}

fn fixture_verdict(verdict: &serde_json::Value) -> ToolVerdict {
    match verdict.as_str() {
        Some("ask") => ToolVerdict::Ask {
            session_approval: true,
        },
        Some("ask_allow_session") => ToolVerdict::Ask {
            session_approval: true,
        },
        Some("deny") => ToolVerdict::Deny,
        _ => ToolVerdict::Allow,
    }
}

#[test]
fn every_shared_parity_resolution_is_the_gateway_verdict() {
    let fixture: serde_json::Value = serde_json::from_str(PARITY_FIXTURE).expect("fixture");
    let cases = fixture["resolutions"].as_array().expect("resolutions");
    assert!(!cases.is_empty());
    for case in cases {
        let permission: PersonaPermissions =
            serde_json::from_value(case["permission"].clone()).expect("permission");
        let persona = PersonaToolRules::from_permissions(&permission);
        assert_eq!(
            persona.verdict(
                case["tool"].as_str().expect("tool"),
                &case["arguments"].to_string()
            ),
            fixture_verdict(&case["verdict"]),
            "{}",
            case["description"]
        );
    }
}

#[test]
fn a_path_argument_that_climbs_out_of_an_allowed_folder_is_not_allowed() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("*", "ask"), ("lookup_find(path=docs/*)", "allow")]),
    )]);
    for climbing in [
        r#"{"path":"docs/../secret/key"}"#,
        r#"{"path":"docs\\..\\secret\\key"}"#,
        r#"{"path":"docs/%2e%2e/secret/key"}"#,
        r#"{"path":"docs/%252e%252e%252fsecret/key"}"#,
        r#"{"path":"docs/sub/../../secret/key"}"#,
    ] {
        assert_eq!(
            persona.verdict("lookup_find", climbing),
            ToolVerdict::Ask {
                session_approval: true
            },
            "{climbing}"
        );
    }
    for inside in [
        r#"{"path":"docs/readme"}"#,
        r#"{"path":"docs/sub/../readme"}"#,
        r#"{"path":"docs/./readme"}"#,
    ] {
        assert_eq!(
            persona.verdict("lookup_find", inside),
            ToolVerdict::Allow,
            "{inside}"
        );
    }
}

#[test]
fn a_path_argument_that_reaches_a_denied_folder_through_traversal_is_denied() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[("lookup_find(path=secret/*)", "deny")]),
    )]);
    for reaching in [
        r#"{"path":"secret/key"}"#,
        r#"{"path":"docs/../secret/key"}"#,
        r#"{"path":"docs\\..\\secret\\key"}"#,
        r#"{"path":"docs/..%2fsecret%2fkey"}"#,
        r#"{"path":"./secret/key"}"#,
    ] {
        assert!(persona.denies("lookup_find", reaching), "{reaching}");
    }
    assert!(!persona.denies("lookup_find", r#"{"path":"docs/secret/key"}"#));
}

#[test]
fn a_command_pattern_beats_the_blanket_rule_in_either_saved_order() {
    for entries in [
        &[
            ("lookup_find(q=public)", "deny"),
            ("lookup_find(q=public*)", "allow"),
        ],
        &[
            ("lookup_find(q=public*)", "allow"),
            ("lookup_find(q=public)", "deny"),
        ],
    ] {
        let persona = rules(vec![("lookup_find", patterns(entries))]);
        assert!(persona.denies("lookup_find", r#"{"q":"public"}"#));
        assert_eq!(
            persona.verdict("lookup_find", r#"{"q":"public-notes"}"#),
            ToolVerdict::Allow
        );
    }
}

#[test]
fn an_exact_tie_of_specificity_goes_to_the_stricter_action() {
    let persona = rules(vec![(
        "lookup_find",
        patterns(&[
            ("lookup_find(q=a*)", "allow"),
            ("lookup_find(q=*a)", "deny"),
        ]),
    )]);
    assert!(persona.denies("lookup_find", r#"{"q":"aa"}"#));
    assert_eq!(
        persona.verdict("lookup_find", r#"{"q":"ab"}"#),
        ToolVerdict::Allow
    );
}
