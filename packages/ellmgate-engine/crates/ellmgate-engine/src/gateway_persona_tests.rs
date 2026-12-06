use serde_json::json;

use super::*;

fn defaults(desktop: Option<&str>, fallback: Option<&str>) -> DefaultAgents {
    serde_json::from_value(json!({ "desktop": desktop, "fallback": fallback }))
        .expect("default agents")
}

fn rows() -> Value {
    json!({
        "reviewer": { "mode": "primary", "managed": true },
        "build": { "mode": "primary", "managed": true },
        "researcher": { "mode": "subagent", "managed": true, "hidden": true },
    })
}

fn choose(
    managed: Option<&Value>,
    defaults: &DefaultAgents,
    client: Option<ClientApp>,
    agent: Option<&str>,
) -> Option<String> {
    PersonaRows {
        managed_agents: managed,
        defaults,
        client,
    }
    .for_agent(agent)
}

#[test]
fn an_agent_with_a_persona_row_sends_its_own_name() {
    let rows = rows();
    let defaults = defaults(Some("reviewer"), Some("build"));
    assert_eq!(
        choose(
            Some(&rows),
            &defaults,
            Some(ClientApp::Desktop),
            Some("build")
        ),
        Some(String::from("build"))
    );
    assert_eq!(
        choose(
            Some(&rows),
            &defaults,
            Some(ClientApp::Tui),
            Some("reviewer")
        ),
        Some(String::from("reviewer"))
    );
}

#[test]
fn an_engine_only_agent_sends_the_app_default_persona() {
    let rows = rows();
    let defaults = defaults(Some("reviewer"), Some("build"));
    for agent in [Some("compaction"), Some("title"), Some("summary"), None] {
        assert_eq!(
            choose(Some(&rows), &defaults, Some(ClientApp::Desktop), agent),
            Some(String::from("reviewer")),
            "{agent:?}"
        );
        assert_eq!(
            choose(Some(&rows), &defaults, Some(ClientApp::Tui), agent),
            Some(String::from("build")),
            "{agent:?}"
        );
    }
}

#[test]
fn an_agent_without_a_persona_row_sends_the_app_default_persona() {
    let rows = rows();
    let defaults = defaults(None, Some("reviewer"));
    assert_eq!(
        choose(
            Some(&rows),
            &defaults,
            Some(ClientApp::Vscode),
            Some("explore")
        ),
        Some(String::from("reviewer"))
    );
}

#[test]
fn a_hidden_persona_is_never_named_because_the_gateway_refuses_it() {
    let rows = rows();
    let defaults = defaults(None, Some("build"));
    assert_eq!(
        choose(
            Some(&rows),
            &defaults,
            Some(ClientApp::Desktop),
            Some("researcher")
        ),
        Some(String::from("build"))
    );
}

#[test]
fn nothing_is_named_when_no_default_has_a_persona_row() {
    let rows = rows();
    let defaults = defaults(Some("plan"), Some("general"));
    assert_eq!(
        choose(
            Some(&rows),
            &defaults,
            Some(ClientApp::Desktop),
            Some("compaction")
        ),
        None
    );
    assert_eq!(
        choose(None, &defaults, Some(ClientApp::Desktop), Some("build")),
        None
    );
}

#[test]
fn the_field_is_the_one_the_gateway_chat_body_reads() {
    assert_eq!(PERSONA_NAME_FIELD, "personaName");
}
