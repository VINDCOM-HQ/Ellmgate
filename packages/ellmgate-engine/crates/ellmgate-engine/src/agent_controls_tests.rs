use axum::http::{HeaderMap, HeaderValue};
use ellmgate_engine_config::{ClientApp, DefaultAgents, DefaultEffort, EffortLevel, EffortPolicy};
use serde_json::{Value, json};

use super::*;

fn lock_for_test() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn with_managed_config<T>(contents: &Value, name: &str, run: impl FnOnce() -> T) -> T {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-agent-controls-test-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ellmgate.json"), contents.to_string()).unwrap();
    let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let result = run();
    drop(managed_scope);
    std::fs::remove_dir_all(&dir).ok();
    result
}

fn workspace(label: &str) -> String {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-agent-controls-ws-{label}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir.to_string_lossy().to_string()
}

fn agent(name: &str, mode: &str, native: bool, hidden: bool) -> Value {
    json!({ "name": name, "mode": mode, "native": native, "hidden": hidden })
}

fn names(agents: &[Value]) -> Vec<String> {
    agents
        .iter()
        .filter_map(|agent| agent.get("name").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

fn roster() -> Vec<Value> {
    vec![
        agent("build", "primary", true, false),
        agent("plan", "primary", true, false),
        agent("general", "subagent", true, false),
        agent("compaction", "primary", true, true),
        agent("reviewer", "all", false, false),
        agent("helper", "subagent", false, false),
    ]
}

fn defaults(pairs: &[(&str, &str)]) -> DefaultAgents {
    let map: serde_json::Map<String, Value> = pairs
        .iter()
        .map(|(key, value)| (key.to_string(), json!(value)))
        .collect();
    default_agents_from(Some(&Value::Object(map)))
}

fn policy(max_effort: EffortLevel, allow_auto: bool) -> EffortPolicy {
    EffortPolicy {
        max_effort,
        default_effort: DefaultEffort::Low,
        allow_auto,
    }
}

#[test]
fn the_default_agent_is_the_one_set_for_the_calling_app() {
    let configured = defaults(&[
        ("desktop", "reviewer"),
        ("tui", "plan"),
        ("fallback", "build"),
    ]);
    assert_eq!(
        resolve_default(&roster(), &configured, Some(ClientApp::Desktop)),
        Some(String::from("reviewer"))
    );
    assert_eq!(
        resolve_default(&roster(), &configured, Some(ClientApp::Tui)),
        Some(String::from("plan"))
    );
}

#[test]
fn an_app_without_its_own_default_uses_the_tenant_fallback() {
    let configured = defaults(&[("desktop", "reviewer"), ("fallback", "plan")]);
    assert_eq!(
        resolve_default(&roster(), &configured, Some(ClientApp::Vscode)),
        Some(String::from("plan"))
    );
    assert_eq!(
        resolve_default(&roster(), &configured, None),
        Some(String::from("plan"))
    );
}

#[test]
fn an_unavailable_default_falls_back_to_the_tenant_fallback_then_the_first_primary() {
    let configured = defaults(&[("tui", "helper"), ("fallback", "missing")]);
    assert_eq!(
        resolve_default(&roster(), &configured, Some(ClientApp::Tui)),
        Some(String::from("build"))
    );
    let hidden_only = defaults(&[("fallback", "compaction")]);
    assert_eq!(
        resolve_default(&roster(), &hidden_only, None),
        Some(String::from("build"))
    );
}

#[test]
fn the_first_enabled_primary_agent_is_chosen_when_nothing_is_configured() {
    let without_build: Vec<Value> = roster().into_iter().skip(1).collect();
    assert_eq!(
        resolve_default(&without_build, &DefaultAgents::default(), None),
        Some(String::from("plan"))
    );
    let subagents_only = vec![agent("general", "subagent", true, false)];
    assert_eq!(
        resolve_default(&subagents_only, &DefaultAgents::default(), None),
        None
    );
}

#[test]
fn disabled_built_in_agents_leave_the_list_but_personas_and_system_agents_stay() {
    let disabled = vec![
        String::from("plan"),
        String::from("general"),
        String::from("compaction"),
        String::from("reviewer"),
    ];
    let kept = without_disabled_natives(roster(), &disabled);
    assert_eq!(names(&kept), ["build", "compaction", "reviewer", "helper"]);
}

#[test]
fn the_default_agent_is_marked_in_the_list() {
    let marked = mark_default(roster(), Some("plan"));
    let flagged: Vec<String> = marked
        .iter()
        .filter(|agent| agent.get("default") == Some(&json!(true)))
        .filter_map(|agent| agent.get("name").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    assert_eq!(flagged, ["plan"]);
    assert!(
        mark_default(roster(), None)
            .iter()
            .all(|agent| agent.get("default").is_none())
    );
}

#[test]
fn the_calling_app_is_read_from_the_client_header() {
    let mut headers = HeaderMap::new();
    headers.insert(
        CLIENT_HEADER,
        HeaderValue::from_static("vscode/0.1.0; api=1; rev=1"),
    );
    assert_eq!(client_from_headers(&headers), Some(ClientApp::Vscode));
    headers.insert(CLIENT_HEADER, HeaderValue::from_static("desktop"));
    assert_eq!(client_from_headers(&headers), Some(ClientApp::Desktop));
    headers.insert(CLIENT_HEADER, HeaderValue::from_static("integration/1.0"));
    assert_eq!(client_from_headers(&headers), None);
    assert_eq!(client_from_headers(&HeaderMap::new()), None);
}

#[test]
fn an_effort_above_the_policy_ceiling_is_refused() {
    let ceiling = policy(EffortLevel::Medium, true);
    assert!(variant_permitted(Some(&ceiling), Some("low")));
    assert!(variant_permitted(Some(&ceiling), Some("medium")));
    assert!(variant_permitted(Some(&ceiling), Some("minimal")));
    assert!(!variant_permitted(Some(&ceiling), Some("high")));
    assert!(!variant_permitted(Some(&ceiling), Some("xhigh")));
    assert!(!variant_permitted(Some(&ceiling), Some("max")));
}

#[test]
fn auto_effort_is_refused_when_the_policy_forbids_it() {
    assert!(!variant_permitted(
        Some(&policy(EffortLevel::Max, false)),
        Some("auto")
    ));
    assert!(variant_permitted(
        Some(&policy(EffortLevel::Max, true)),
        Some("auto")
    ));
}

#[test]
fn no_policy_or_no_variant_leaves_the_turn_alone() {
    assert!(variant_permitted(None, Some("max")));
    assert!(variant_permitted(
        Some(&policy(EffortLevel::Off, false)),
        None
    ));
    assert!(variant_permitted(
        Some(&policy(EffortLevel::Off, false)),
        Some("vendor-specific")
    ));
}

#[test]
fn the_variant_is_read_from_the_turn_or_its_model() {
    assert_eq!(
        requested_variant(&json!({ "variant": "high" })),
        Some("high")
    );
    assert_eq!(
        requested_variant(&json!({ "model": { "variant": "low" } })),
        Some("low")
    );
    assert_eq!(requested_variant(&json!({})), None);
}

#[test]
fn managed_controls_are_read_from_the_provisioned_config() {
    let _guard = lock_for_test();
    let managed = json!({
        "default_agents": { "tui": "plan", "fallback": "build" },
        "disabledNativeAgents": ["explore"],
        "effortPolicy": { "maxEffort": "medium", "defaultEffort": "low", "allowAuto": false },
    });
    with_managed_config(&managed, "read", || {
        assert_eq!(managed_default_agents().tui.as_deref(), Some("plan"));
        assert_eq!(managed_disabled_native_agents(), ["explore"]);
        assert_eq!(
            managed_effort_policy().map(|policy| policy.max_effort),
            Some(EffortLevel::Medium)
        );
    });
}

#[test]
fn a_disabled_built_in_agent_is_gone_from_the_list_task_targets_and_permissions() {
    let _guard = lock_for_test();
    let managed = json!({ "disabledNativeAgents": ["plan", "explore"] });
    with_managed_config(&managed, "disabled", || {
        let directory = workspace("disabled");
        let listed = names(&crate::agent::agents_all(&directory));
        assert!(!listed.iter().any(|name| name == "plan"));
        assert!(!listed.iter().any(|name| name == "explore"));
        assert!(listed.iter().any(|name| name == "build"));
        assert!(crate::agent::agent_get(&directory, "plan").is_none());
        assert!(crate::agent::agent_permission(&directory, "explore").is_empty());
    });
}

#[test]
fn the_default_for_each_app_comes_from_the_console() {
    let _guard = lock_for_test();
    let managed = json!({
        "default_agents": { "desktop": "plan", "fallback": "build" },
    });
    with_managed_config(&managed, "default", || {
        let directory = workspace("default");
        assert_eq!(default_for(&directory, Some(ClientApp::Desktop)), "plan");
        assert_eq!(default_for(&directory, Some(ClientApp::Tui)), "build");
        assert_eq!(
            requested_or_default(&directory, Some("plan"), Some(ClientApp::Tui)),
            "plan"
        );
        assert_eq!(
            requested_or_default(&directory, Some(" "), Some(ClientApp::Desktop)),
            "plan"
        );
        let listed = crate::agent::agents_for_client(&directory, Some(ClientApp::Desktop));
        let flagged: Vec<String> = listed
            .iter()
            .filter(|agent| agent.get("default") == Some(&json!(true)))
            .filter_map(|agent| agent.get("name").and_then(Value::as_str))
            .map(str::to_string)
            .collect();
        assert_eq!(flagged, ["plan"]);
    });
}

#[test]
fn a_disabled_default_falls_back_rather_than_naming_a_missing_agent() {
    let _guard = lock_for_test();
    let managed = json!({
        "default_agents": { "tui": "plan" },
        "disabledNativeAgents": ["plan"],
    });
    with_managed_config(&managed, "disabled-default", || {
        let directory = workspace("disabled-default");
        assert_eq!(default_for(&directory, Some(ClientApp::Tui)), "build");
    });
}

#[test]
fn no_hard_coded_default_agent_fallback_is_left_in_the_engine() {
    let sources = [
        ("prompt.rs", include_str!("prompt.rs")),
        ("prompt/commands.rs", include_str!("prompt/commands.rs")),
        (
            "prompt/agent_cycle.rs",
            include_str!("prompt/agent_cycle.rs"),
        ),
        ("session.rs", include_str!("session.rs")),
        ("session/shell.rs", include_str!("session/shell.rs")),
        ("turn_gate.rs", include_str!("turn_gate.rs")),
        (
            "tools/task_teammate.rs",
            include_str!("tools/task_teammate.rs"),
        ),
        (
            "tools/task_teammate/team.rs",
            include_str!("tools/task_teammate/team.rs"),
        ),
        (
            "tools/task_teammate/launch.rs",
            include_str!("tools/task_teammate/launch.rs"),
        ),
        ("mode_switch.rs", include_str!("mode_switch.rs")),
    ];
    let quoted = format!("\"{}\"", concat!("bu", "ild"));
    for (name, source) in sources {
        let production = source.split("#[cfg(test)]").next().unwrap_or(source);
        assert!(
            !production.contains(&quoted),
            "{name} still names a hard-coded default agent"
        );
    }
}
