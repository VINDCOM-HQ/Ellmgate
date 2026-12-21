use super::*;
use serde_json::json;

#[test]
fn forbids_blanket_always_for_bash_capability_categories() {
    assert!(forbids_blanket_always("bash:file_delete", false));
    assert!(forbids_blanket_always("bash:privilege_escalation", false));
}

#[test]
fn forbids_blanket_always_for_mcp_requests() {
    assert!(forbids_blanket_always("some_mcp_tool", true));
}

#[test]
fn forbids_blanket_always_for_high_impact_builtins() {
    assert!(forbids_blanket_always("webfetch", false));
}

#[test]
fn allows_blanket_always_for_ordinary_permissions() {
    assert!(!forbids_blanket_always("edit", false));
    assert!(!forbids_blanket_always("read", false));
    assert!(!forbids_blanket_always("bash", false));
}

#[test]
fn intents_from_config_value_maps_every_field_into_a_rule_shaped_entry() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    assert_eq!(
        ruleset,
        vec![json!({
            "permission": "bash",
            "pattern": "*",
            "intent": "delete",
            "pathPattern": "secrets/**",
            "action": "deny"
        })]
    );
}

#[test]
fn intents_from_config_value_preserves_recursive_and_force_flags() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "build/**", "recursive": true, "force": false, "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    assert_eq!(
        ruleset,
        vec![json!({
            "permission": "bash",
            "pattern": "*",
            "intent": "delete",
            "pathPattern": "build/**",
            "recursive": true,
            "force": false,
            "action": "deny"
        })]
    );
}

#[test]
fn intents_from_config_value_drops_a_rule_missing_a_required_field() {
    let raw = json!([{ "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }]);
    assert_eq!(intents_from_config_value(&raw), Vec::<Value>::new());
}

#[test]
fn an_admin_authored_intent_rule_actually_denies_the_matching_shell_intent_end_to_end() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    let intent = crate::shell_parser::Intent::Delete {
        path: String::from("secrets/api-key.env"),
        recursive: false,
        force: true,
    };
    let matched = evaluate_intent("bash", &intent, &[&ruleset]);
    assert_eq!(matched.get("action").and_then(Value::as_str), Some("deny"));
}

#[test]
fn a_recursive_scoped_delete_rule_denies_rm_rf_but_not_the_same_path_rm_f() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "**", "recursive": true, "action": "deny" }),
    ];
    let recursive = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: true,
        force: true,
    };
    let non_recursive = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: true,
    };
    assert_eq!(
        evaluate_intent("bash", &recursive, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &non_recursive, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("ask")
    );
}

#[test]
fn a_force_scoped_delete_rule_denies_rm_f_regardless_of_recursive() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "**", "force": true, "action": "deny" }),
    ];
    let recursive_and_force = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: true,
        force: true,
    };
    let force_only = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: true,
    };
    let neither = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: false,
    };
    assert_eq!(
        evaluate_intent("bash", &recursive_and_force, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &force_only, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &neither, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("ask")
    );
}

#[test]
fn a_delete_rule_with_no_recursive_or_force_set_matches_any_combination_of_flags() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "build/**", "action": "deny" }),
    ];
    for (recursive, force) in [(true, true), (false, true), (false, false)] {
        let intent = crate::shell_parser::Intent::Delete {
            path: String::from("build/output"),
            recursive,
            force,
        };
        assert_eq!(
            evaluate_intent("bash", &intent, &[&ruleset])
                .get("action")
                .and_then(Value::as_str),
            Some("deny"),
            "recursive={recursive} force={force} should still match a flag-agnostic rule"
        );
    }
}

#[test]
fn an_admin_authored_intent_rule_does_not_deny_a_non_matching_path() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    let intent = crate::shell_parser::Intent::Delete {
        path: String::from("build/output.tmp"),
        recursive: false,
        force: true,
    };
    let matched = evaluate_intent("bash", &intent, &[&ruleset]);
    assert_eq!(matched.get("action").and_then(Value::as_str), Some("ask"));
}

fn catch_all(action: &str) -> Value {
    json!({ "permission": "*", "pattern": "*", "action": action })
}

fn strictest(contexts: Vec<(String, Value)>) -> String {
    let decisions: Vec<Value> = contexts.into_iter().map(|(_, rule)| rule).collect();
    combine_decisions(&decisions)
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("ask")
        .to_string()
}

fn shell_decision(command: &str, ruleset: &[Value]) -> String {
    let normalised =
        crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
    strictest(build_contexts_with(
        TargetKind::Text,
        "bash",
        &[command.to_string()],
        ruleset,
        &[],
        Some(&normalised),
    ))
}

fn bounded_decision(command: &str, ruleset: &[Value], ceilings: &[Vec<Value>]) -> String {
    let normalised =
        crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
    let contexts = build_contexts_with(
        TargetKind::Text,
        "bash",
        &[command.to_string()],
        ruleset,
        &[],
        Some(&normalised),
    );
    let bounded = contexts
        .into_iter()
        .map(|(pattern, decided)| {
            let limited = ceiling::bounded(
                (TargetKind::Text, "bash", &pattern),
                Some(&normalised),
                ceilings,
                &[],
                decided,
            );
            (pattern, limited)
        })
        .collect();
    strictest(bounded)
}

const ORDINARY_SIDE_EFFECTS: [&str; 6] = [
    "mkdir x",
    "cat README.md",
    "curl https://example.com",
    "cp README.md docs/README.md",
    "rm src/old.ts",
    "npm test 2>&1 | tee test.log",
];

#[test]
fn a_catch_all_allow_lets_ordinary_reads_writes_and_fetches_run_without_a_prompt() {
    for command in ORDINARY_SIDE_EFFECTS {
        assert_eq!(
            shell_decision(command, &[catch_all("allow")]),
            "allow",
            "{command}"
        );
    }
}

#[test]
fn a_tool_level_bash_allow_does_not_by_itself_allow_side_effects() {
    let ruleset = [json!({ "permission": "bash", "pattern": "*", "action": "allow" })];
    for command in ORDINARY_SIDE_EFFECTS {
        assert_eq!(shell_decision(command, &ruleset), "ask", "{command}");
    }
}

#[test]
fn a_command_pattern_allow_after_the_catch_all_is_not_a_catch_all_and_keeps_the_ask() {
    let ruleset = [
        catch_all("allow"),
        json!({ "permission": "bash", "pattern": "mkdir *", "action": "allow" }),
    ];
    assert_eq!(shell_decision("mkdir x", &ruleset), "ask");
    assert_eq!(shell_decision("cat README.md", &ruleset), "allow");
}

#[test]
fn a_later_bash_ask_decides_the_call_so_its_intents_still_ask() {
    let ruleset = [
        catch_all("allow"),
        json!({ "permission": "bash", "pattern": "*", "action": "ask" }),
    ];
    for command in ORDINARY_SIDE_EFFECTS {
        assert_eq!(shell_decision(command, &ruleset), "ask", "{command}");
    }
}

#[test]
fn a_catch_all_ask_or_deny_gives_the_intents_the_same_action() {
    assert_eq!(shell_decision("mkdir x", &[catch_all("ask")]), "ask");
    assert_eq!(shell_decision("mkdir x", &[catch_all("deny")]), "deny");
}

#[test]
fn explore_shaped_rules_still_ask_before_rm() {
    let ruleset = [
        catch_all("deny"),
        json!({ "permission": "bash", "pattern": "*", "action": "allow" }),
        json!({ "permission": "read", "pattern": "*", "action": "allow" }),
    ];
    assert_eq!(shell_decision("rm notes.txt", &ruleset), "ask");
    assert_eq!(shell_decision("mkdir x", &ruleset), "ask");
}

#[test]
fn an_intent_rule_still_governs_its_intent_under_a_catch_all_allow() {
    let ruleset = [
        catch_all("allow"),
        json!({ "permission": "*", "intent": "write", "pathPattern": "secrets/*", "pattern": "*", "action": "ask" }),
        json!({ "permission": "*", "intent": "network", "pattern": "*", "action": "deny", "managed": true }),
    ];
    assert_eq!(shell_decision("mkdir secrets/new", &ruleset), "ask");
    assert_eq!(shell_decision("mkdir build", &ruleset), "allow");
    assert_eq!(shell_decision("curl https://example.com", &ruleset), "deny");
}

#[test]
fn protected_places_stay_denied_under_a_catch_all_allow() {
    for command in [
        "rm -rf .git/hooks",
        "cp pypirc.example .pypirc",
        "cp cert.p12 backup.p12",
        "touch .ellmgate/state",
    ] {
        assert_eq!(
            shell_decision(command, &[catch_all("allow")]),
            "deny",
            "{command}"
        );
    }
}

#[test]
fn a_read_only_ceiling_still_refuses_writes_under_a_catch_all_allow() {
    let ceilings = [crate::delegation::read_only_rules()];
    assert_eq!(
        bounded_decision("mkdir x", &[catch_all("allow")], &ceilings),
        "deny"
    );
    assert_eq!(
        bounded_decision("rm src/old.ts", &[catch_all("allow")], &ceilings),
        "deny"
    );
    assert_eq!(
        bounded_decision("cat README.md", &[catch_all("allow")], &ceilings),
        "allow"
    );
}

#[test]
fn a_ceiling_without_a_catch_all_keeps_a_catch_all_child_asking() {
    let parent = vec![json!({ "permission": "bash", "pattern": "*", "action": "allow" })];
    assert_eq!(
        bounded_decision("mkdir x", &[catch_all("allow")], &[parent]),
        "ask"
    );
    let open_parent = vec![catch_all("allow")];
    assert_eq!(
        bounded_decision("mkdir x", &[catch_all("allow")], &[open_parent]),
        "allow"
    );
}

#[test]
fn only_a_rule_for_every_tool_and_target_without_intent_fields_is_a_catch_all() {
    let tagged = json!({ "permission": "*", "pattern": "*", "action": "allow", "managed": true, "managedLayer": "persona", "position": 3, "ruleId": "r1" });
    assert_eq!(intent::catch_all_decision(&tagged), Some(tagged.clone()));
    for narrower in [
        json!({ "permission": "bash", "pattern": "*", "action": "allow" }),
        json!({ "permission": "*", "pattern": "git *", "action": "allow" }),
        json!({ "permission": "*", "pattern": "*", "intent": "write", "action": "allow" }),
        json!({ "permission": "*", "pattern": "*", "pathPattern": "src/*", "action": "allow" }),
        json!({ "permission": "*", "pattern": "*", "urlPattern": "https://*", "action": "allow" }),
        json!({ "permission": "*", "pattern": "*", "envPattern": "PATH", "action": "allow" }),
    ] {
        assert_eq!(intent::catch_all_decision(&narrower), None, "{narrower}");
    }
}

const SETUP_SECRET_WRITES: [&str; 6] = [
    "cp .npmrc.example .npmrc",
    "tee .npmrc",
    "cp certs/dev.pem dev.pem",
    "rm server.key",
    "cp backup/id_rsa id_rsa",
    "mv tmp.pub id_ed25519.pub",
];

#[test]
fn setup_style_secret_files_are_no_longer_a_built_in_deny() {
    for command in SETUP_SECRET_WRITES {
        assert_eq!(
            shell_decision(command, &[catch_all("allow")]),
            "allow",
            "{command}"
        );
    }
}

#[test]
fn setup_style_secret_files_are_marked_for_the_forced_secret_file_ask() {
    for command in SETUP_SECRET_WRITES {
        let normalised =
            crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
        assert!(changes_secret_file(&normalised), "{command}");
    }
    for command in ["cp backup/id_rsa ./id_rsa", "tee ./.env", "rm ././dev.key"] {
        let normalised =
            crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
        assert!(changes_secret_file(&normalised), "{command}");
    }
    for command in ["cat .npmrc", "cat dev.pem", "mkdir certs"] {
        let normalised =
            crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
        assert!(!changes_secret_file(&normalised), "{command}");
    }
}

#[test]
fn a_secret_file_in_any_sub_folder_is_marked_for_the_forced_ask() {
    for command in [
        "tee apps/api/.env",
        "cp a config/.env",
        "tee sub/.npmrc",
        "cp a keys/dev.key",
        "rm deploy/certs/site.pem",
    ] {
        let normalised =
            crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
        assert!(changes_secret_file(&normalised), "{command}");
    }
    for command in ["tee src/keys.ts", "cp a docs/env.md", "cat apps/api/.env"] {
        let normalised =
            crate::shell_parser::normalise_command(command, crate::shell_parser::Shell::Bash);
        assert!(!changes_secret_file(&normalised), "{command}");
    }
}
