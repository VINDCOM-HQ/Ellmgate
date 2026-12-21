use serde_json::json;

use super::*;

fn lock() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn with_managed<T>(name: &str, config: &serde_json::Value, run: impl FnOnce() -> T) -> T {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(scratch.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(scratch.path());
    run()
}

fn narrowed(tool_set: &[&str]) -> serde_json::Value {
    json!({ "version": 3, "toolSet": tool_set })
}

#[test]
fn a_managed_persona_harness_is_read_from_the_managed_config() {
    let _guard = lock();
    let config =
        json!({ "agent": { "reviewer": { "managed": true, "harness": narrowed(&["read"]) } } });
    let found = with_managed("harness-lookup-managed", &config, || for_agent("reviewer"));
    let found = found.unwrap_or_else(|| panic!("the persona has a harness"));
    assert_eq!(found.source, Source::Managed);
    assert_eq!(found.definition.version, 3);
    assert_eq!(found.definition.tool_set, Some(vec![String::from("read")]));
}

#[test]
fn managed_config_cannot_override_a_built_in_harness() {
    let _guard = lock();
    let config =
        json!({ "agent": { "plan": { "managed": true, "harness": narrowed(&["bash"]) } } });
    let found = with_managed("harness-lookup-builtin", &config, || for_agent("plan"));
    assert_eq!(found, builtin("plan"));
    assert_eq!(found.map(|harness| harness.source), Some(Source::BuiltIn));
}

#[test]
fn an_entry_not_marked_managed_carries_no_harness() {
    let agents = json!({ "rogue": { "harness": narrowed(&["read"]) } });
    assert!(managed_from(&agents, "rogue").is_none());
}

#[test]
fn a_local_config_harness_is_never_read() {
    let _guard = lock();
    let local =
        json!({ "agent": { "rogue": { "managed": true, "harness": narrowed(&["read"]) } } })
            .to_string();
    let found = with_managed("harness-lookup-local", &json!({}), || {
        crate::config::developer_override_scope::with(&local, || for_agent("rogue"))
    });
    assert!(found.is_none());
}

#[test]
fn an_unreadable_managed_harness_fails_closed() {
    let agents =
        json!({ "broken": { "managed": true, "harness": { "version": 1, "unknown": true } } });
    let found = managed_from(&agents, "broken").unwrap_or_else(|| panic!("fails closed"));
    assert_eq!(
        found.definition.tool_set,
        Some(vec![String::from("invalid"), String::from("question")])
    );
    assert_eq!(found.source, Source::Managed);
}

#[test]
fn an_agent_without_a_harness_has_none() {
    let _guard = lock();
    let config = json!({ "agent": { "plain": { "managed": true, "prompt": "p" } } });
    assert!(with_managed("harness-lookup-none", &config, || for_agent("plain")).is_none());
}

#[test]
fn a_managed_harness_is_parsed_once_until_its_content_changes() {
    let first = json!({ "cached": { "managed": true, "harness": narrowed(&["read"]) } });
    let again = json!({ "cached": { "managed": true, "harness": narrowed(&["read"]) } });
    let changed = json!({ "cached": { "managed": true, "harness": narrowed(&["grep"]) } });
    let one = managed_from(&first, "cached").unwrap_or_else(|| panic!("parsed"));
    let two = managed_from(&again, "cached").unwrap_or_else(|| panic!("cached"));
    assert!(Arc::ptr_eq(&one, &two));
    let three = managed_from(&changed, "cached").unwrap_or_else(|| panic!("re-parsed"));
    assert!(!Arc::ptr_eq(&one, &three));
    assert_eq!(three.definition.tool_set, Some(vec![String::from("grep")]));
}
