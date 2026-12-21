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
    run(&scratch.path().to_string_lossy())
}

fn audited(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> bool {
    while let Ok(notice) = events.try_recv() {
        let properties = &notice.payload["properties"];
        if notice.kind == Some(crate::event_kind::EventKind::AgentPermissionDenied)
            && properties["sessionId"] == session_id
            && properties["toolName"] == super::REFUSAL_PERMISSION
        {
            return true;
        }
    }
    false
}

fn names(agents: &[Value]) -> Vec<String> {
    agents
        .iter()
        .filter_map(|agent| agent["name"].as_str().map(str::to_string))
        .collect()
}

fn other_app() -> &'static str {
    match crate::agent_controls::host_client() {
        Some(ellmgate_engine_config::ClientApp::Desktop) => "vscode",
        _ => "desktop",
    }
}

#[test]
fn an_agent_offered_only_in_another_app_is_left_out_of_the_list() {
    let _guard = lock();
    let config = json!({
        "agentAvailability": { "plan": [other_app()] },
        "agent": { "hr-helper": { "managed": true, "mode": "primary", "prompt": "HR.", "apps": [other_app()] } }
    });
    let listed = with_managed("availability-list", &config, |directory| {
        names(&crate::agent::agents_for_client(directory, None))
    });
    assert!(!listed.contains(&String::from("plan")), "{listed:?}");
    assert!(!listed.contains(&String::from("hr-helper")), "{listed:?}");
    assert!(listed.contains(&String::from("build")), "{listed:?}");
}

#[test]
fn a_turn_with_an_agent_from_another_app_is_refused_and_audited() {
    let _guard = lock();
    let config = json!({ "agentAvailability": { "plan": [other_app()] } });
    let mut events = crate::event_hub::subscribe();
    let refused = with_managed("availability-gate", &config, |directory| {
        crate::turn_gate::gate_agent_available(directory, "availability-session", "plan")
    });
    let error = refused
        .err()
        .unwrap_or_else(|| panic!("the agent is refused"));
    let refusal = crate::turn_gate::refusal_of(&error).cloned();
    assert_eq!(refusal, Some(crate::turn_gate::Refusal::AgentNotAvailable));
    assert!(audited(&mut events, "availability-session"));
}

#[test]
fn a_switched_off_agent_is_refused_without_an_availability_audit() {
    let _guard = lock();
    let config = json!({ "disabledNativeAgents": ["plan"] });
    let mut events = crate::event_hub::subscribe();
    let refused = with_managed("availability-disabled", &config, |directory| {
        crate::turn_gate::gate_agent_available(directory, "disabled-session", "plan")
    });
    assert!(refused.is_err());
    assert!(!audited(&mut events, "disabled-session"));
}
