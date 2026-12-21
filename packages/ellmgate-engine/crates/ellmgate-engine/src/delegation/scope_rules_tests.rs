use serde_json::json;

use super::*;

fn globs(entries: &[&str]) -> Vec<String> {
    entries.iter().map(|entry| (*entry).to_string()).collect()
}

fn decided(rules: &[Value], target: &str) -> String {
    crate::permission::decide(crate::permission::TargetKind::Text, "edit", target, rules)
}

#[test]
fn edits_are_allowed_only_inside_the_scope() {
    let rules = scope_rules(&globs(&["src/**", "README.md"]), "/work/tree");
    assert_eq!(decided(&rules, "src/a/b.rs"), "allow");
    assert_eq!(decided(&rules, "README.md"), "allow");
    assert_eq!(decided(&rules, "Cargo.toml"), "deny");
    assert_eq!(decided(&rules, "../outside.txt"), "deny");
}

#[test]
fn shell_paths_are_never_matched_as_raw_text() {
    let rules = scope_rules(&globs(&["src/**"]), r"C:\work\tree");
    assert!(
        rules.iter().all(|rule| rule.get("intent").is_none()),
        "{rules:?}"
    );
}

#[test]
fn every_scope_rule_is_marked_and_delegated_rules_keep_it() {
    let rules = scope_rules(&globs(&["src/**"]), "/w");
    assert!(rules.iter().all(|rule| rule[SCOPE_MARKER] == json!(true)));
    let layer = delegated(rules);
    assert!(layer.iter().all(|rule| rule[SCOPE_MARKER] == json!(true)));
}

#[test]
fn no_scope_adds_no_rules() {
    let base = child_restrictions(&[], false);
    assert_eq!(scoped(base.clone(), &[], "/w"), base);
    let narrowed = scoped(base.clone(), &globs(&["src/**"]), "/w");
    let added = narrowed.as_array().map_or(0, Vec::len) - base.as_array().map_or(0, Vec::len);
    assert_eq!(added, scope_rules(&globs(&["src/**"]), "/w").len());
}

#[test]
fn the_stored_scope_is_read_back_from_the_rules() {
    let record = json!({ "permission": scoped(child_restrictions(&[], false), &globs(&["src/**", "docs/*.md"]), "/w") });
    assert_eq!(stored_scope(&record), Some(globs(&["src/**", "docs/*.md"])));
    assert_eq!(stored_scope(&json!({ "permission": [] })), None);
}

#[test]
fn scope_entries_must_stay_inside_the_project() {
    for refused in [
        "",
        "../x/**",
        "src/../../x",
        "/etc/**",
        "\\\\server\\share",
        "C:/Windows/**",
        "~/.ssh/*",
        "src/\u{0}x",
    ] {
        assert!(normalised_scope(&globs(&[refused])).is_err(), "{refused:?}");
    }
    assert_eq!(
        normalised_scope(&globs(&["./src/**", "docs\\*.md"])),
        Ok(globs(&["src/**", "docs/*.md"]))
    );
    let too_many: Vec<String> = (0..=MAX_SCOPE_ENTRIES)
        .map(|index| format!("f{index}"))
        .collect();
    assert!(normalised_scope(&too_many).is_err());
}

#[test]
fn a_resumed_scope_must_match_the_stored_one() {
    let stored = globs(&["src/**"]);
    assert!(scope_kept(Some(&stored), &[]));
    assert!(scope_kept(Some(&stored), &globs(&["src/**"])));
    assert!(!scope_kept(Some(&stored), &globs(&["docs/**"])));
    assert!(scope_kept(None, &globs(&["docs/**"])));
}

#[test]
fn a_scope_never_reaches_outside_the_worktree() {
    let rules = scope_rules(&globs(&["**"]), "/w");
    assert_eq!(decided(&rules, "src/a.rs"), "allow");
    assert_eq!(decided(&rules, "../other/a.rs"), "deny");
    assert_eq!(decided(&rules, "/etc/passwd"), "deny");
    assert_eq!(decided(&rules, "C:/Windows/x"), "deny");
}

#[test]
fn a_required_scope_must_be_narrower_than_everything() {
    let required = crate::harness::limits::DelegationPolicy {
        require_scope: true,
        ..crate::harness::limits::DelegationPolicy::default()
    };
    for broad in ["*", "**", ".", "*.rs", "**/x", "?x"] {
        let refused = scope_refusal(
            "/tmp/scope-broad",
            "scope-broad",
            &required,
            true,
            &globs(&[broad]),
        );
        assert!(refused.is_some(), "{broad} is too broad");
    }
    let narrow = scope_refusal(
        "/tmp/scope-broad",
        "scope-broad",
        &required,
        true,
        &globs(&["src/**"]),
    );
    assert!(narrow.is_none());
    let open = crate::harness::limits::DelegationPolicy::default();
    assert!(
        scope_refusal(
            "/tmp/scope-broad",
            "scope-broad",
            &open,
            true,
            &globs(&["**"])
        )
        .is_none()
    );
}

#[test]
fn the_scope_rules_record_their_worktree() {
    let rules = scope_rules(&globs(&["src/**"]), r"C:\work\tree");
    assert_eq!(
        scope_bounds(&rules),
        vec![(String::from("C:/work/tree"), String::from("src/**"))]
    );
}
