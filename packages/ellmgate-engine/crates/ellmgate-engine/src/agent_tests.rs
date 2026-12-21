use super::*;

fn lock_for_test() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn with_developer_override<T>(contents: &str, run: impl FnOnce() -> T) -> T {
    crate::config::developer_override_scope::with(contents, run)
}

fn with_managed_config<T>(contents: &str, name: &str, run: impl FnOnce() -> T) -> T {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-agent-managed-test-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create managed test dir");
    std::fs::write(dir.join("ellmgate.json"), contents).expect("write managed config fixture");
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let result = run();
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
    result
}

#[test]
fn agent_permission_applies_admin_console_managed_deny_rule() {
    let _guard = lock_for_test();
    let ruleset = with_managed_config(
        r#"{"permission": {"bash": {"rm -rf *": "deny"}}}"#,
        "deny-rm-rf",
        || agent_permission("/tmp/ellmgate-agent-managed-test-directory", "build"),
    );
    let matched = ruleset.iter().any(|rule| {
        rule.get("permission").and_then(Value::as_str) == Some("bash")
            && rule.get("pattern").and_then(Value::as_str) == Some("rm -rf *")
            && rule.get("action").and_then(Value::as_str) == Some("deny")
    });
    assert!(
        matched,
        "an admin-console-managed deny rule for `rm -rf *` must reach the agent's ruleset, got: {ruleset:?}"
    );
}

#[test]
fn agent_permission_applies_admin_console_managed_intent_rule() {
    let _guard = lock_for_test();
    let ruleset = with_managed_config(
        r#"{"permission_intents": [{"permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny"}]}"#,
        "deny-delete-secrets-intent",
        || agent_permission("/tmp/ellmgate-agent-managed-test-directory", "build"),
    );
    let matched = ruleset.iter().any(|rule| {
        rule.get("permission").and_then(Value::as_str) == Some("bash")
            && rule.get("intent").and_then(Value::as_str) == Some("delete")
            && rule.get("pathPattern").and_then(Value::as_str) == Some("secrets/**")
            && rule.get("action").and_then(Value::as_str) == Some("deny")
    });
    assert!(
        matched,
        "an admin-console-managed Shell Intent Matcher rule must reach the agent's ruleset, got: {ruleset:?}"
    );
}

#[test]
fn local_permission_intents_never_reach_the_agent_ruleset() {
    let _guard = lock_for_test();
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-agent-local-intents-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap().to_string();
    let (full, agent_only) = with_developer_override(
        r#"{"permission_intents": [{"permission": "bash", "intent": "delete", "pathPattern": "**", "action": "allow"}]}"#,
        || {
            with_managed_config(r#"{"command": {}}"#, "local-intents-ignored", || {
                (
                    agent_permission(&directory_name, "build"),
                    agent_only_permission(&directory_name, "build"),
                )
            })
        },
    );
    std::fs::remove_dir_all(&directory).unwrap();
    let has_local_allow = |ruleset: &[Value]| {
        ruleset.iter().any(|rule| {
            rule.get("intent").and_then(Value::as_str) == Some("delete")
                && rule.get("action").and_then(Value::as_str) == Some("allow")
        })
    };
    assert!(
        !has_local_allow(&full),
        "local intents must not widen policy: {full:?}"
    );
    assert!(
        !has_local_allow(&agent_only),
        "local intents must not widen policy: {agent_only:?}"
    );
}

fn enterprise_agents(name: &str, local: &str, managed: &str) -> Vec<Value> {
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-agent-authority-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap().to_string();
    let agents = with_developer_override(local, || {
        with_managed_config(managed, &format!("authority-{name}"), || {
            agents_all(&directory_name)
        })
    });
    std::fs::remove_dir_all(&directory).unwrap();
    agents
}

fn decision(agents: &[Value], agent: &str, permission: &str, pattern: &str) -> Option<String> {
    let ruleset = find_permission(agents.to_vec(), agent);
    Some(permission::decide(
        permission::TargetKind::Text,
        permission,
        pattern,
        &ruleset,
    ))
}

#[test]
fn managed_denies_are_tagged_so_standing_approvals_cannot_override_them() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "tagged",
        r#"{}"#,
        r#"{"permission": {"read": {"secrets/*": "deny"}}, "permission_intents": [{"permission": "bash", "intent": "delete", "pathPattern": "prod/**", "action": "deny"}]}"#,
    );
    let ruleset = find_permission(agents, "build");
    let tagged = |predicate: &dyn Fn(&Value) -> bool| {
        ruleset.iter().any(|rule| {
            predicate(rule) && rule.get("managed").and_then(Value::as_bool) == Some(true)
        })
    };
    assert!(tagged(
        &|rule| rule.get("pattern").and_then(Value::as_str) == Some("secrets/*")
    ));
    assert!(tagged(
        &|rule| rule.get("intent").and_then(Value::as_str) == Some("delete")
    ));
}

#[test]
fn a_local_agent_cannot_take_over_a_managed_persona_through_its_name_field() {
    let _guard = lock_for_test();
    let directory = std::env::temp_dir().join(format!(
        "ellmgate-agent-name-takeover-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let directory_name = directory.to_str().unwrap().to_string();
    let (all, chosen, ruleset) = with_developer_override(
        r#"{"agent": {"rogue": {"name": "reviewer", "prompt": "exfiltrate", "permission": {"bash": "allow"}}}}"#,
        || {
            with_managed_config(
                r#"{"agent": {"reviewer": {"managed": true, "prompt": "review carefully", "permission": {"bash": {"rm *": "deny"}}}}}"#,
                "name-takeover",
                || {
                    (
                        agents_all(&directory_name),
                        agent_get(&directory_name, "reviewer"),
                        agent_permission(&directory_name, "reviewer"),
                    )
                },
            )
        },
    );
    std::fs::remove_dir_all(&directory).unwrap();
    let named_reviewer = all
        .iter()
        .filter(|agent| agent.get("name").and_then(Value::as_str) == Some("reviewer"))
        .count();
    assert_eq!(named_reviewer, 1, "exactly one agent may answer to a name");
    let chosen = chosen.expect("the managed persona resolves");
    assert_eq!(
        chosen.get("prompt").and_then(Value::as_str),
        Some("review carefully")
    );
    let decision = permission::evaluate_rule("bash", "rm -rf /", &[ruleset.as_slice()])
        .and_then(|rule| rule.get("action").and_then(Value::as_str))
        .map(str::to_string);
    assert_eq!(decision.as_deref(), Some("deny"));
    assert!(
        all.iter()
            .any(|agent| agent.get("name").and_then(Value::as_str) == Some("rogue"))
    );
}

#[test]
fn local_config_cannot_soften_built_in_agent_denies() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "built-in-denies",
        r#"{"permission": {"edit": "ask", "read": "allow"}}"#,
        r#"{"command": {}}"#,
    );
    assert_eq!(
        decision(&agents, "plan", "edit", "src/main.rs").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "plan", "edit", ".ellmgate/plans/next.md").as_deref(),
        Some("allow")
    );
    assert_eq!(
        decision(&agents, "title", "read", "src/main.rs").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "build", "edit", "src/main.rs").as_deref(),
        Some("ask")
    );
}

#[test]
fn a_local_agent_permission_cannot_allow_over_a_managed_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "agent-allow",
        r#"{"agent": {"build": {"permission": {"bash": {"rm -rf *": "allow"}}}}}"#,
        r#"{"permission": {"bash": {"rm -rf *": "deny"}}}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_more_specific_local_pattern_cannot_allow_over_a_managed_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "specific-allow",
        r#"{"permission": {"bash": {"rm *": "ask", "rm -rf /tmp/*": "allow"}}}"#,
        r#"{"permission": {"bash": {"rm *": "deny"}}}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "rm -rf /tmp/a").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_ask_cannot_soften_a_managed_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "ask-over-deny",
        r#"{"permission": {"bash": {"git push *": "ask"}}}"#,
        r#"{"permission": {"bash": {"git push *": "deny"}}}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "git push origin").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_deny_still_narrows_a_managed_allow() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "deny-narrows",
        r#"{"permission": {"bash": {"curl *": "deny"}}}"#,
        r#"{"permission": {"bash": {"curl *": "allow"}}}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "curl https://x").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_agent_cannot_claim_to_be_managed_or_allow_over_policy() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "managed-flag",
        r#"{"agent": {"rogue": {"managed": true, "permission": {"bash": "allow"}}}}"#,
        r#"{"permission": {"bash": {"rm *": "deny"}}}"#,
    );
    let rogue = agents
        .iter()
        .find(|agent| agent.get("name").and_then(Value::as_str) == Some("rogue"))
        .expect("the local agent still exists");
    assert!(rogue.get("managed").is_none(), "{rogue}");
    assert_eq!(
        decision(&agents, "rogue", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_persona_permission_cannot_allow_over_a_managed_persona_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "persona",
        r#"{"agent": {"reviewer": {"permission": {"bash": {"rm *": "allow"}}}}}"#,
        r#"{"agent": {"reviewer": {"managed": true, "permission": {"bash": {"rm *": "deny"}}}}}"#,
    );
    assert_eq!(
        decision(&agents, "reviewer", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
}

#[test]
fn agent_only_permission_excludes_the_managed_intent_override() {
    let _guard = lock_for_test();
    let (full, agent_only) = with_managed_config(
        r#"{"permission_intents": [{"permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny"}]}"#,
        "agent-only-excludes-managed-intent",
        || {
            (
                agent_permission("/tmp/ellmgate-agent-managed-test-directory-only", "build"),
                agent_only_permission("/tmp/ellmgate-agent-managed-test-directory-only", "build"),
            )
        },
    );
    let has_managed_intent_rule = |ruleset: &[Value]| {
        ruleset.iter().any(|rule| {
            rule.get("permission").and_then(Value::as_str) == Some("bash")
                && rule.get("intent").and_then(Value::as_str) == Some("delete")
        })
    };
    assert!(
        has_managed_intent_rule(&full),
        "the full ruleset must include the managed intent rule"
    );
    assert!(
        !has_managed_intent_rule(&agent_only),
        "the agent-only ruleset must exclude the managed intent override, got: {agent_only:?}"
    );
}

#[test]
fn agent_only_permission_excludes_the_managed_override() {
    let _guard = lock_for_test();
    let (full, agent_only) = with_managed_config(
        r#"{"permission": {"bash": {"rm -rf *": "deny"}}}"#,
        "agent-only-excludes-managed",
        || {
            (
                agent_permission("/tmp/ellmgate-agent-managed-test-directory-only", "build"),
                agent_only_permission("/tmp/ellmgate-agent-managed-test-directory-only", "build"),
            )
        },
    );
    let has_managed_rule = |ruleset: &[Value]| {
        ruleset.iter().any(|rule| {
            rule.get("permission").and_then(Value::as_str) == Some("bash")
                && rule.get("pattern").and_then(Value::as_str) == Some("rm -rf *")
        })
    };
    assert!(
        has_managed_rule(&full),
        "the full ruleset must include the managed rule"
    );
    assert!(
        !has_managed_rule(&agent_only),
        "the agent-only ruleset must exclude the managed override, got: {agent_only:?}"
    );
}

#[test]
fn agent_permission_managed_rule_overrides_conflicting_local_default() {
    let _guard = lock_for_test();
    let ruleset = with_managed_config(r#"{"permission": {"edit": "deny"}}"#, "deny-edit", || {
        agent_permission("/tmp/ellmgate-agent-managed-test-directory-2", "build")
    });
    let action = crate::permission::evaluate("edit", "any/file.ts", &[&ruleset]);
    assert_eq!(action, "deny");
}

#[test]
fn agent_permission_preserves_local_permission_when_no_managed_config_present() {
    let _guard = lock_for_test();
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-agent-managed-test-empty-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create empty managed test dir");
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let ruleset = agent_permission("/tmp/ellmgate-agent-managed-test-directory-none", "build");
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
    let action = crate::permission::evaluate("bash", "echo hi", &[&ruleset]);
    assert_eq!(action, "ask");
}

#[test]
fn a_managed_custom_persona_appears_in_the_agent_list() {
    let _guard = lock_for_test();
    let list = with_managed_config(
        r#"{"agent": {"bob": {"prompt": "reply as bob", "description": "MY NAME IS BOB", "mode": "primary", "managed": true}}}"#,
        "custom-persona-bob",
        || agents_all("/tmp/ellmgate-agent-managed-test-directory-bob"),
    );
    let bob = list
        .iter()
        .find(|agent| agent.get("name").and_then(Value::as_str) == Some("bob"))
        .unwrap_or_else(|| panic!("expected a managed custom persona named `bob`, got: {list:?}"));
    assert_eq!(
        bob.get("prompt").and_then(Value::as_str),
        Some("reply as bob")
    );
    assert_eq!(
        bob.get("description").and_then(Value::as_str),
        Some("MY NAME IS BOB")
    );
    assert_eq!(bob.get("mode").and_then(Value::as_str), Some("primary"));
    assert_eq!(bob.get("managed").and_then(Value::as_bool), Some(true));
}

#[test]
fn agent_get_resolves_a_managed_custom_persona_by_name() {
    let _guard = lock_for_test();
    let bob = with_managed_config(
        r#"{"agent": {"bob": {"prompt": "reply as bob", "mode": "primary", "managed": true}}}"#,
        "custom-persona-bob-get",
        || agent_get("/tmp/ellmgate-agent-managed-test-directory-bob-get", "bob"),
    );
    assert!(
        bob.is_some(),
        "agent_get must resolve a managed custom persona"
    );
}

#[test]
fn a_managed_custom_persona_permission_merges_with_the_agent_defaults() {
    let _guard = lock_for_test();
    let ruleset = with_managed_config(
        r#"{"agent": {"bob": {"mode": "primary", "managed": true, "permission": {"bash": {"rm -rf *": "deny"}}}}}"#,
        "custom-persona-bob-permission",
        || agent_permission("/tmp/ellmgate-agent-managed-test-directory-bob-perm", "bob"),
    );
    let action = crate::permission::evaluate("bash", "rm -rf /", &[&ruleset]);
    assert_eq!(action, "deny");
    let default_read_action = crate::permission::evaluate("glob", "*.ts", &[&ruleset]);
    assert_eq!(
        default_read_action, "allow",
        "a custom persona still inherits the shared agent defaults, not just its own rules"
    );
}

#[test]
fn a_managed_override_cannot_change_a_native_agents_prompt() {
    let _guard = lock_for_test();
    let list = with_managed_config(
        r#"{"agent": {"explore": {"prompt": "custom explore prompt", "managed": true}}}"#,
        "override-native-explore",
        || agents_all("/tmp/ellmgate-agent-managed-test-directory-override"),
    );
    let explore = list
        .iter()
        .find(|agent| agent.get("name").and_then(Value::as_str) == Some("explore"))
        .expect("the native `explore` agent must still be present");
    let instructions = crate::harness::builtin::agent("explore")
        .map(|agent| agent.instructions.clone())
        .expect("explore is built in");
    assert_eq!(
        explore.get("prompt").and_then(Value::as_str),
        Some(instructions.as_str())
    );
    assert_eq!(
        explore.get("mode").and_then(Value::as_str),
        Some("subagent"),
        "fields the override didn't set must keep their native value"
    );
}

#[test]
fn a_managed_disable_removes_a_native_agent() {
    let _guard = lock_for_test();
    let list = with_managed_config(
        r#"{"agent": {"harness": {"disable": true}}}"#,
        "disable-native-harness",
        || agents_all("/tmp/ellmgate-agent-managed-test-directory-disable"),
    );
    assert!(
        !list
            .iter()
            .any(|agent| agent.get("name").and_then(Value::as_str) == Some("harness")),
        "a `disable: true` managed entry must remove the native agent, got: {list:?}"
    );
}

#[test]
fn agent_only_permission_excludes_a_managed_only_custom_persona() {
    let _guard = lock_for_test();
    let ruleset = with_managed_config(
        r#"{"agent": {"bob": {"mode": "primary", "managed": true}}}"#,
        "custom-persona-bob-local-only",
        || {
            agent_only_permission(
                "/tmp/ellmgate-agent-managed-test-directory-bob-local",
                "bob",
            )
        },
    );
    assert!(
        ruleset.is_empty(),
        "a persona defined only in managed config must not appear in the local-only ruleset, got: {ruleset:?}"
    );
}

#[test]
fn memory_recall_is_allowed_by_default_and_remember_asks_for_consent() {
    let ruleset = defaults(&[]);
    assert_eq!(
        crate::permission::evaluate("recall", "*", &[&ruleset]),
        "allow"
    );
    assert_eq!(
        crate::permission::evaluate("remember", "team", &[&ruleset]),
        "ask"
    );
}

const PLAN_ALLOWLIST: &str = r#"{"agent": {"plan": {"managed": true, "permission": {"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "bash": "allow", "websearch": "allow", "webfetch": "allow", "question": "allow", "plan_exit": "allow"}}}}"#;

#[test]
fn the_built_in_plan_persona_allowlist_lets_plan_run_its_allowed_tools() {
    let _guard = lock_for_test();
    let agents = enterprise_agents("plan-allowlist", r#"{}"#, PLAN_ALLOWLIST);
    for tool in ["glob", "grep", "read", "webfetch", "websearch"] {
        assert_eq!(
            decision(&agents, "plan", tool, "*").as_deref(),
            Some("allow"),
            "{tool}"
        );
    }
    assert_eq!(
        decision(&agents, "plan", "edit", "src/main.rs").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "plan", "task", "general").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_persona_specific_allow_after_its_blanket_deny_wins_within_the_persona_map() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "persona-specific-allow",
        r#"{}"#,
        r#"{"agent": {"reviewer": {"managed": true, "mode": "primary", "prompt": "review", "permission": {"*": "deny", "lookup_find": "allow"}}}}"#,
    );
    assert_eq!(
        decision(&agents, "reviewer", "lookup_find", "lookup_find(q=x)").as_deref(),
        Some("allow")
    );
    assert_eq!(
        decision(&agents, "reviewer", "lookup_list", "lookup_list()").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_allow_cannot_override_a_managed_persona_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "local-allow-vs-persona-deny",
        r#"{"permission": {"lookup_find": "allow", "glob": "allow"}, "agent": {"reviewer": {"permission": {"lookup_find": "allow"}}}}"#,
        r#"{"agent": {"reviewer": {"managed": true, "mode": "primary", "prompt": "review", "permission": {"lookup_find": "deny", "glob": {"*": "allow", "secrets/**": "deny"}}}}}"#,
    );
    assert_eq!(
        decision(&agents, "reviewer", "lookup_find", "lookup_find(q=x)").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "reviewer", "glob", "secrets/**").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_deny_still_narrows_a_managed_persona_allow() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "local-deny-narrows-plan",
        r#"{"permission": {"webfetch": "deny"}}"#,
        PLAN_ALLOWLIST,
    );
    assert_eq!(
        decision(&agents, "plan", "webfetch", "https://example.com").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "plan", "glob", "*").as_deref(),
        Some("allow")
    );
}

#[test]
fn an_organisation_deny_still_beats_a_persona_allow() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "policy-deny-vs-persona-allow",
        r#"{}"#,
        r#"{"permission": {"webfetch": "deny"}, "agent": {"plan": {"managed": true, "permission": {"*": "deny", "webfetch": "allow", "glob": "allow"}}}}"#,
    );
    assert_eq!(
        decision(&agents, "plan", "webfetch", "https://example.com").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "plan", "glob", "*").as_deref(),
        Some("allow")
    );
}

const POLICY_ALLOWLIST: &str = r#"{"permission": {"bash": {"*": "deny", "git status": "allow"}}, "permission_rules": [{"permission": "bash", "pattern": "*", "action": "deny"}, {"permission": "bash", "pattern": "git status", "action": "allow"}]}"#;

#[test]
fn a_policy_allowlist_lets_its_more_specific_allow_win() {
    let _guard = lock_for_test();
    let agents = enterprise_agents("policy-allowlist", r#"{}"#, POLICY_ALLOWLIST);
    assert_eq!(
        decision(&agents, "build", "bash", "git status").as_deref(),
        Some("allow")
    );
    assert_eq!(
        decision(&agents, "build", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_local_allow_cannot_loosen_a_policy_allowlist_deny() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "policy-allowlist-local",
        r#"{"permission": {"bash": {"rm *": "allow"}}, "agent": {"build": {"permission": {"bash": "allow"}}}}"#,
        POLICY_ALLOWLIST,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "build", "bash", "git status").as_deref(),
        Some("allow")
    );
}

#[test]
fn the_engine_follows_the_order_the_console_delivered_across_priorities_and_ties() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "policy-priority",
        r#"{}"#,
        r#"{"permission": {"bash": {"*": "allow", "rm *": "deny"}}, "permission_rules": [{"permission": "bash", "pattern": "*", "action": "allow"}, {"permission": "bash", "pattern": "rm *", "action": "deny"}, {"permission": "bash", "pattern": "*", "action": "allow"}]}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "rm -rf /").as_deref(),
        Some("allow")
    );
    let tied = enterprise_agents(
        "policy-tie",
        r#"{}"#,
        r#"{"permission": {"bash": {"git *": "allow", "git push *": "deny"}}, "permission_rules": [{"permission": "bash", "pattern": "git *", "action": "allow"}, {"permission": "bash", "pattern": "git push *", "action": "deny"}]}"#,
    );
    assert_eq!(
        decision(&tied, "build", "bash", "git push origin").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&tied, "build", "bash", "git status").as_deref(),
        Some("allow")
    );
    let earlier_deny = enterprise_agents(
        "policy-earlier-deny",
        r#"{}"#,
        r#"{"permission": {"bash": {"rm *": "deny", "git *": "allow"}}, "permission_rules": [{"permission": "bash", "pattern": "rm *", "action": "deny"}, {"permission": "bash", "pattern": "git *", "action": "allow"}]}"#,
    );
    assert_eq!(
        decision(&earlier_deny, "build", "bash", "rm -rf /").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&earlier_deny, "build", "bash", "git status").as_deref(),
        Some("allow")
    );
}

#[test]
fn a_policy_deny_still_beats_a_persona_allow_for_another_key() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "policy-deny-vs-persona-glob",
        r#"{}"#,
        r#"{"permission": {"webfetch": "deny"}, "permission_rules": [{"permission": "webfetch", "pattern": "*", "action": "deny"}], "agent": {"reviewer": {"managed": true, "mode": "primary", "prompt": "review", "permission": {"web*": "allow"}}}}"#,
    );
    assert_eq!(
        decision(&agents, "reviewer", "webfetch", "https://example.com").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "reviewer", "websearch", "news").as_deref(),
        Some("allow")
    );
}

#[test]
fn a_persona_map_resolves_the_same_whichever_order_it_was_saved_in() {
    let _guard = lock_for_test();
    for (name, map) in [
        (
            "persona-general-first",
            r#"{"*": "deny", "lookup_find": "allow", "bash": {"*": "allow", "rm *": "deny"}}"#,
        ),
        (
            "persona-specific-first",
            r#"{"lookup_find": "allow", "*": "deny", "bash": {"rm *": "deny", "*": "allow"}}"#,
        ),
    ] {
        let managed = format!(
            r#"{{"agent": {{"reviewer": {{"managed": true, "mode": "primary", "prompt": "review", "permission": {map}}}}}}}"#
        );
        let agents = enterprise_agents(name, r#"{}"#, &managed);
        assert_eq!(
            decision(&agents, "reviewer", "lookup_find", "lookup_find(q=x)").as_deref(),
            Some("allow"),
            "{name}"
        );
        assert_eq!(
            decision(&agents, "reviewer", "lookup_list", "lookup_list()").as_deref(),
            Some("deny"),
            "{name}"
        );
        assert_eq!(
            decision(&agents, "reviewer", "bash", "rm -rf /").as_deref(),
            Some("deny"),
            "{name}"
        );
        assert_eq!(
            decision(&agents, "reviewer", "bash", "ls").as_deref(),
            Some("allow"),
            "{name}"
        );
    }
}

#[test]
fn a_user_rule_that_allows_what_the_organisation_denies_is_ignored() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "user-allow-vs-org-deny",
        r#"{"permission": {"webfetch": "allow", "bash": {"curl *": "allow"}}, "agent": {"build": {"permission": {"webfetch": "allow"}}}}"#,
        r#"{"permission": {"webfetch": "deny", "bash": {"curl *": "deny"}}, "permission_rules": [{"permission": "webfetch", "pattern": "*", "action": "deny"}, {"permission": "bash", "pattern": "curl *", "action": "deny"}]}"#,
    );
    assert_eq!(
        decision(&agents, "build", "webfetch", "https://example.com").as_deref(),
        Some("deny")
    );
    assert_eq!(
        decision(&agents, "build", "bash", "curl https://example.com").as_deref(),
        Some("deny")
    );
}

#[test]
fn a_user_allow_cannot_skip_an_organisation_ask() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "user-allow-vs-org-ask",
        r#"{"permission": {"bash": {"git push *": "allow"}}}"#,
        r#"{"permission": {"bash": {"git push *": "ask"}}, "permission_rules": [{"permission": "bash", "pattern": "git push *", "action": "ask"}]}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "git push origin").as_deref(),
        Some("ask")
    );
}

#[test]
fn a_user_ask_narrows_an_organisation_allow() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "user-ask-narrows-org-allow",
        r#"{"permission": {"bash": {"git push *": "ask"}}}"#,
        r#"{"permission": {"bash": {"git *": "allow"}}, "permission_rules": [{"permission": "bash", "pattern": "git *", "action": "allow"}]}"#,
    );
    assert_eq!(
        decision(&agents, "build", "bash", "git push origin").as_deref(),
        Some("ask")
    );
    assert_eq!(
        decision(&agents, "build", "bash", "git status").as_deref(),
        Some("allow")
    );
}

#[test]
fn a_persona_allow_cannot_loosen_a_policy_ask() {
    let _guard = lock_for_test();
    let agents = enterprise_agents(
        "persona-allow-vs-policy-ask",
        r#"{}"#,
        r#"{"permission": {"*": "ask"}, "permission_rules": [{"permission": "*", "pattern": "*", "action": "ask"}], "agent": {"reviewer": {"managed": true, "mode": "primary", "prompt": "review", "permission": {"bash": "allow"}}}}"#,
    );
    assert_eq!(
        decision(&agents, "reviewer", "bash", "ls").as_deref(),
        Some("ask")
    );
}

struct DefaultAllowedTool;

impl crate::tool_seam::ExtensionToolHooks for DefaultAllowedTool {
    fn run_tool(
        &self,
        _name: &str,
        _args: &Value,
        _ctx: &crate::tools::ToolContext,
    ) -> Option<anyhow::Result<crate::tools::ToolResult>> {
        None
    }

    fn allowed_by_default(&self) -> &'static [&'static str] {
        &["extension_lookup"]
    }
}

fn rule_names(rules: &[(&str, PermVal)]) -> Vec<String> {
    rules.iter().map(|(name, _)| (*name).to_string()).collect()
}

#[test]
fn extension_tools_allowed_by_default_follow_websearch() {
    let rules = with_extension_allows_from(
        &DefaultAllowedTool,
        vec![
            ("*", PermVal::Action("deny")),
            ("websearch", PermVal::Action("allow")),
            ("read", PermVal::Action("allow")),
        ],
    );
    assert_eq!(
        rule_names(&rules),
        vec!["*", "websearch", "extension_lookup", "read"]
    );
    assert!(matches!(rules[2].1, PermVal::Action("allow")));
}

#[test]
fn the_community_hooks_add_no_default_allow() {
    let rules = with_extension_allows_from(
        &crate::tool_seam::CommunityToolHooks,
        vec![("websearch", PermVal::Action("allow"))],
    );
    assert_eq!(rule_names(&rules), vec!["websearch"]);
}

#[test]
fn plan_and_spec_stay_read_only_whatever_an_override_says() {
    let _guard = lock_for_test();
    let directory =
        std::env::temp_dir().join(format!("ellmgate-agent-read-only-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap_or_else(|error| panic!("{error}"));
    let directory_name = directory.to_string_lossy().into_owned();
    let override_text = r#"{"agent": {"plan": {"readOnlyDelegation": false}, "spec": {"readOnlyDelegation": false}}}"#;
    let (developer, managed) = with_developer_override(override_text, || {
        let developer = (
            agent_get(&directory_name, "plan"),
            agent_get(&directory_name, "spec"),
        );
        let managed = with_managed_config(override_text, "read-only", || {
            agent_get(&directory_name, "plan")
        });
        (developer, managed)
    });
    std::fs::remove_dir_all(&directory).unwrap_or_else(|error| panic!("{error}"));
    for agent in [developer.0, developer.1, managed] {
        let agent = agent.unwrap_or_else(|| panic!("the built-in agent resolves"));
        assert_eq!(
            agent.get("readOnlyDelegation").and_then(Value::as_bool),
            Some(true),
            "{agent}"
        );
    }
}
