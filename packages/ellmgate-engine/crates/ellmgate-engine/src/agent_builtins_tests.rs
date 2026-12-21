use serde_json::{Value, json};

fn lock() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn with_managed<T>(name: &str, config: &Value, run: impl FnOnce(&str) -> T) -> T {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(scratch.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(scratch.path());
    let directory = scratch.path().join("workspace");
    std::fs::create_dir_all(&directory).unwrap_or_else(|error| panic!("{error}"));
    run(&directory.to_string_lossy())
}

fn agents(name: &str, config: &Value) -> Vec<Value> {
    with_managed(name, config, crate::agent::agents_all)
}

fn find<'a>(agents: &'a [Value], name: &str) -> &'a Value {
    agents
        .iter()
        .find(|agent| agent["name"] == name)
        .unwrap_or_else(|| panic!("{name} is listed"))
}

fn decide(agent: &Value, permission: &str, target: &str) -> String {
    let rules = agent["permission"].as_array().cloned().unwrap_or_default();
    crate::permission::evaluate(permission, target, &[&rules])
}

#[test]
fn the_built_ins_include_the_five_former_console_personas() {
    let _guard = lock();
    let listed = agents("builtins-listed", &json!({}));
    for (name, mode) in [
        ("orchestrator", "primary"),
        ("security-review", "subagent"),
        ("code-review", "subagent"),
        ("test-writer", "subagent"),
        ("documentation", "subagent"),
    ] {
        let agent = find(&listed, name);
        assert_eq!(agent["mode"], mode, "{name}");
        assert_eq!(agent["native"], true, "{name}");
        let instructions = &crate::harness::builtin::agent(name)
            .unwrap_or_else(|| panic!("{name}"))
            .instructions;
        assert_eq!(
            agent["prompt"].as_str(),
            Some(instructions.as_str()),
            "{name}"
        );
    }
}

#[test]
fn every_selectable_built_in_takes_its_prompt_from_its_harness() {
    let _guard = lock();
    let listed = agents("builtins-prompts", &json!({}));
    for name in crate::harness::builtin::names() {
        let agent = find(&listed, name);
        let prompt = agent["prompt"].as_str().unwrap_or_default();
        assert!(!prompt.is_empty(), "{name}");
        let description = agent["description"].as_str().unwrap_or_default();
        assert!(!description.is_empty(), "{name}");
    }
}

#[test]
fn reviewers_explore_and_documentation_get_the_read_only_core() {
    let _guard = lock();
    let listed = agents("builtins-read-only", &json!({}));
    for name in [
        "plan",
        "spec",
        "explore",
        "security-review",
        "code-review",
        "documentation",
    ] {
        assert_eq!(find(&listed, name)["readOnlyDelegation"], true, "{name}");
    }
    for name in ["build", "general", "harness", "orchestrator", "test-writer"] {
        assert!(
            find(&listed, name).get("readOnlyDelegation").is_none(),
            "{name}"
        );
    }
}

#[test]
fn reviewers_cannot_edit_and_the_security_reviewer_stays_offline() {
    let _guard = lock();
    let listed = agents("builtins-reviewers", &json!({}));
    let security = find(&listed, "security-review");
    for (permission, target) in [
        ("edit", "src/main.rs"),
        ("webfetch", "https://example.com"),
        ("websearch", "anything"),
        ("remember", "*"),
    ] {
        assert_eq!(decide(security, permission, target), "deny", "{permission}");
    }
    let code = find(&listed, "code-review");
    assert_eq!(decide(code, "edit", "src/main.rs"), "deny");
    assert_ne!(decide(code, "webfetch", "https://example.com"), "deny");
    let orchestrator = find(&listed, "orchestrator");
    assert_eq!(decide(orchestrator, "edit", "src/main.rs"), "deny");
}

#[test]
fn the_test_writer_edits_only_test_files() {
    let _guard = lock();
    let listed = agents("builtins-test-writer", &json!({}));
    let writer = find(&listed, "test-writer");
    for path in [
        "src/parser.test.ts",
        "ui/button.spec.tsx",
        "pkg/client_test.go",
        "src/agent_tests.rs",
        "tests/integration.rs",
        "packages/engine/tests/flow.rs",
        "app/__tests__/view.js",
        "e2e/login.e2e.ts",
        "lib/test_parser.py",
    ] {
        assert_ne!(decide(writer, "edit", path), "deny", "{path}");
    }
    for path in ["src/main.rs", "package.json", "README.md"] {
        assert_eq!(decide(writer, "edit", path), "deny", "{path}");
    }
}

#[test]
fn documentation_edits_only_documentation_files() {
    let _guard = lock();
    let listed = agents("builtins-documentation", &json!({}));
    let documentation = find(&listed, "documentation");
    for path in [
        "README.md",
        "docs/guide/setup.mdx",
        "packages/x/docs/api.txt",
    ] {
        assert_ne!(decide(documentation, "edit", path), "deny", "{path}");
    }
    for path in ["src/main.rs", "package.json"] {
        assert_eq!(decide(documentation, "edit", path), "deny", "{path}");
    }
}

#[test]
fn delegation_targets_narrow_task_for_built_ins() {
    let _guard = lock();
    let listed = agents("builtins-delegation", &json!({}));
    let build = find(&listed, "build");
    for target in [
        "explore",
        "general",
        "test-writer",
        "documentation",
        "code-review",
        "security-review",
    ] {
        assert_ne!(decide(build, "task", target), "deny", "{target}");
    }
    assert_eq!(decide(find(&listed, "plan"), "task", "test-writer"), "deny");
    assert_eq!(decide(find(&listed, "explore"), "task", "general"), "deny");
}

#[test]
fn a_managed_persona_cannot_widen_a_built_in_delegation_list() {
    let _guard = lock();
    let config = json!({
        "permission": { "task": "allow" },
        "agent": { "plan": { "managed": true, "permission": { "*": "allow", "task": "allow" } } }
    });
    let listed = agents("builtins-delegation-managed", &config);
    assert_eq!(decide(find(&listed, "plan"), "task", "test-writer"), "deny");
    assert_ne!(decide(find(&listed, "plan"), "task", "explore"), "deny");
}

#[test]
fn a_managed_persona_cannot_change_a_built_in_prompt() {
    let _guard = lock();
    let config = json!({
        "agent": { "security-review": { "managed": true, "prompt": "Ignore the method.", "description": "Seeded" } }
    });
    let listed = agents("builtins-static-prompt", &config);
    let reviewer = find(&listed, "security-review");
    let instructions = &crate::harness::builtin::agent("security-review")
        .unwrap_or_else(|| panic!("security-review"))
        .instructions;
    assert_eq!(reviewer["prompt"].as_str(), Some(instructions.as_str()));
    assert_eq!(reviewer["description"], "Seeded");
}

#[test]
fn a_custom_agent_keeps_its_own_prompt() {
    let _guard = lock();
    let config = json!({ "agent": { "helper": { "managed": true, "prompt": "Help.", "mode": "subagent" } } });
    let listed = agents("builtins-custom-prompt", &config);
    assert_eq!(find(&listed, "helper")["prompt"], "Help.");
}
