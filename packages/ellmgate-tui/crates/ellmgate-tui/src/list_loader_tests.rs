use super::*;

fn agent(name: &str, mode: AgentMode, hidden: Option<bool>) -> AgentProfile {
    coloured_agent(name, mode, hidden, None)
}

fn coloured_agent(
    name: &str,
    mode: AgentMode,
    hidden: Option<bool>,
    color: Option<&str>,
) -> AgentProfile {
    let value = serde_json::json!({
        "name": name,
        "description": format!("{name} description"),
        "mode": mode,
        "hidden": hidden,
        "color": color,
        "toolRules": [],
    });
    match serde_json::from_value(value) {
        Ok(profile) => profile,
        Err(error) => panic!("agent profile fixture: {error}"),
    }
}

fn plain(name: &str) -> ListRow {
    ListRow::from((
        String::from(name),
        String::from(name),
        format!("{name} description"),
    ))
}

#[test]
fn the_agents_picker_offers_only_agents_that_can_lead_a_session() {
    let rows = agent_rows(vec![
        agent("build", AgentMode::Primary, None),
        agent("scout", AgentMode::Subagent, None),
        agent("triage", AgentMode::All, Some(false)),
        agent("vault", AgentMode::Primary, Some(true)),
    ]);
    assert_eq!(rows, vec![plain("build"), plain("triage")]);
}

#[test]
fn the_agents_picker_keeps_each_persona_colour() {
    let rows = agent_rows(vec![
        coloured_agent("build", AgentMode::Primary, None, Some("#3DF5A7")),
        agent("plan", AgentMode::Primary, None),
        coloured_agent("scout", AgentMode::Subagent, None, Some("#FF0000")),
    ]);
    assert_eq!(
        rows,
        vec![
            ListRow {
                accent: Some(String::from("#3DF5A7")),
                ..plain("build")
            },
            plain("plan"),
        ]
    );
}
