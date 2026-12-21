use super::*;

fn with_usage(id: &str) -> AgentSession {
    let mut session = session(id);
    session.usage = Some(
        serde_json::from_value(serde_json::json!({
            "own": { "costUsd": 0.01, "tokens": { "inputTokens": 1, "outputTokens": 1,
                "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
            "subtree": { "costUsd": 0.04, "tokens": { "inputTokens": 3, "outputTokens": 3,
                "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
            "byPersona": [
                { "persona": "build", "costUsd": 0.01, "tokens": { "inputTokens": 1,
                    "outputTokens": 1, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
                { "persona": "explore", "costUsd": 0.03, "tokens": { "inputTokens": 2,
                    "outputTokens": 2, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } }
            ]
        }))
        .expect("usage"),
    );
    session
}

#[test]
fn the_open_sessions_cost_comes_from_its_usage() {
    let mut app = AppState::new();
    open(&mut app, "s");
    app.apply(AppEvent::SessionRefreshed(with_usage("s")));
    let cost = app.session_cost().expect("usage known");
    assert!((cost.total - 0.04).abs() < 1e-9);
    assert_eq!(
        app.session_cost_total().map(|c| (c * 100.0).round()),
        Some(4.0)
    );
}

#[test]
fn the_cost_command_shows_own_sub_agent_and_persona_cost() {
    let mut app = AppState::new();
    open(&mut app, "s");
    app.apply(AppEvent::SessionRefreshed(with_usage("s")));
    app.run_command(crate::commands::CommandId::Cost, "");
    let Some(Overlay::Info { lines, .. }) = app.overlay.as_ref() else {
        panic!("the cost details open");
    };
    assert!(
        lines.iter().any(|line| line == "Sub-agents        $0.0300"),
        "{lines:?}"
    );
    assert!(
        lines
            .iter()
            .any(|line| line.contains("explore") && line.contains("$0.0300"))
    );
}

#[test]
fn without_usage_the_cost_falls_back_to_the_transcript() {
    let mut app = AppState::new();
    open(&mut app, "s");
    assert!(app.session_cost().is_none());
    assert_eq!(app.session_cost_total(), Some(0.0));
}
