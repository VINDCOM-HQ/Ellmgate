use serde_json::{Value, json};

use super::*;

#[test]
fn literal_and_star_patterns_match() {
    assert!(wildcard_match("read", "read"));
    assert!(wildcard_match("read", "*"));
    assert!(wildcard_match("", "*"));
    assert!(!wildcard_match("read", "write"));
    assert!(!wildcard_match("read", "rea"));
    assert!(wildcard_match("/a/b.txt", "/a/*"));
    assert!(wildcard_match("/a/b/c.txt", "/a/*"));
    assert!(!wildcard_match("/a/b.env", "*.txt"));
    assert!(wildcard_match("src/lib/mod.rs", "src/*/*.rs"));
    assert!(!wildcard_match("src/mod.ts", "src/*/*.rs"));
}

#[test]
fn a_trailing_space_star_makes_the_arguments_optional() {
    assert!(wildcard_match("ls -la", "ls *"));
    assert!(wildcard_match("ls", "ls *"));
    assert!(!wildcard_match("lsblk", "ls *"));
    assert!(!wildcard_match("ls", "ls -*"));
    assert!(wildcard_match("ls -a", "ls -*"));
}

#[test]
fn question_mark_matches_exactly_one_character() {
    assert!(wildcard_match("gita", "git?"));
    assert!(!wildcard_match("git", "git?"));
    assert!(!wildcard_match("gitab", "git?"));
}

#[test]
fn star_spans_newlines_and_other_characters_are_literal() {
    assert!(wildcard_match("echo a\necho b", "echo *"));
    assert!(wildcard_match(
        "a.b(c)[d]{e}|f^g$h+i",
        "a.b(c)[d]{e}|f^g$h+i"
    ));
    assert!(!wildcard_match("axb", "a.b"));
    assert!(wildcard_match("C\\path", "C\\path"));
    assert!(wildcard_match("aaab", "*a*b"));
    assert!(!wildcard_match("aaa", "*a*b"));
}

#[test]
fn home_tokens_expand_only_as_a_whole_leading_segment() {
    let home = crate::config::home().replace('\\', "/");
    assert_eq!(expand("~"), home);
    assert_eq!(expand("~/projects/*"), format!("{home}/projects/*"));
    assert_eq!(expand("$HOME/projects/*"), format!("{home}/projects/*"));
    assert_eq!(expand("$HOME"), home);
    assert_eq!(expand("$HOMEWORK/*"), "$HOMEWORK/*");
    assert_eq!(expand("~alice/*"), "~alice/*");
    assert_eq!(expand("src\\*.ts"), "src/*.ts");
}

#[test]
fn config_entries_become_rules_in_declaration_order() {
    let rules = from_config_value(&json!({
        "bash": { "git *": "allow", "rm *": "deny", "bad": 3 },
        "edit": "ask",
        "ignored": 7
    }));
    assert_eq!(
        rules,
        vec![
            json!({ "permission": "bash", "pattern": "git *", "action": "allow" }),
            json!({ "permission": "bash", "pattern": "rm *", "action": "deny" }),
            json!({ "permission": "edit", "action": "ask", "pattern": "*" }),
        ]
    );
    assert!(from_config_value(&json!(["edit"])).is_empty());
}

#[test]
fn typed_config_matches_the_value_form() {
    let typed = from_config(vec![
        (
            "bash",
            PermVal::Patterns(vec![(String::from("git *"), String::from("allow"))]),
        ),
        ("edit", PermVal::Action("ask")),
    ]);
    let value = from_config_value(&json!({ "bash": { "git *": "allow" }, "edit": "ask" }));
    assert_eq!(typed, value);
    assert_eq!(
        serde_json::to_string(&typed[1]).unwrap_or_default(),
        r#"{"permission":"edit","action":"ask","pattern":"*"}"#
    );
}

#[test]
fn merge_keeps_every_layer_in_order() {
    let merged = merge(vec![
        vec![json!({ "permission": "a", "action": "allow", "pattern": "*" })],
        Vec::new(),
        vec![json!({ "permission": "b", "action": "deny", "pattern": "*" })],
    ]);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[1]["permission"], "b");
}

#[test]
fn the_latest_applicable_rule_governs_and_nothing_applicable_asks() {
    let allow = vec![json!({ "permission": "read", "action": "allow", "pattern": "*" })];
    assert_eq!(evaluate("read", "/x", &[&allow]), "allow");
    let empty: Vec<Value> = Vec::new();
    assert_eq!(evaluate("read", "/x", &[&empty]), "ask");
    let ordered = vec![
        json!({ "permission": "read", "action": "allow", "pattern": "*" }),
        json!({ "permission": "read", "action": "ask", "pattern": "*.env" }),
    ];
    assert_eq!(evaluate("read", "/a/secret.env", &[&ordered]), "ask");
    assert_eq!(evaluate("read", "/a/main.rs", &[&ordered]), "allow");
}

#[test]
fn a_later_layer_overrides_an_earlier_one() {
    let user = vec![json!({ "permission": "bash", "action": "allow", "pattern": "rm *" })];
    let managed = vec![json!({ "permission": "bash", "action": "deny", "pattern": "*" })];
    assert_eq!(evaluate("bash", "rm -rf /", &[&user, &managed]), "deny");
    assert_eq!(evaluate("bash", "rm -rf /", &[&managed, &user]), "allow");
}

#[test]
fn intent_rules_never_govern_a_literal_check() {
    let rules = vec![
        json!({ "permission": "bash", "action": "allow", "pattern": "*" }),
        json!({ "permission": "bash", "intent": "delete", "action": "deny", "pattern": "*" }),
    ];
    assert_eq!(evaluate("bash", "rm x", &[&rules]), "allow");
}

#[test]
fn an_allow_never_covers_a_traversing_path() {
    let rules = vec![
        json!({ "permission": "read", "action": "deny", "pattern": "*" }),
        json!({ "permission": "read", "action": "allow", "pattern": "*" }),
    ];
    assert_eq!(evaluate("read", "src/../etc/passwd", &[&rules]), "deny");
    assert_eq!(evaluate("read", "src\\..\\x", &[&rules]), "deny");
    assert_eq!(evaluate("read", "src/main.rs", &[&rules]), "allow");
    assert_eq!(evaluate("bash", "cat ../x", &[&rules]), "ask");
}
