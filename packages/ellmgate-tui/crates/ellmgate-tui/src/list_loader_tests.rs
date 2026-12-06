use super::*;

fn agent(name: &str, mode: AgentMode, hidden: Option<bool>) -> AgentProfile {
    let value = serde_json::json!({
        "name": name,
        "description": format!("{name} description"),
        "mode": mode,
        "hidden": hidden,
        "toolRules": [],
    });
    match serde_json::from_value(value) {
        Ok(profile) => profile,
        Err(error) => panic!("agent profile fixture: {error}"),
    }
}

#[test]
fn the_agents_picker_offers_only_agents_that_can_lead_a_session() {
    let rows = agent_rows(vec![
        agent("build", AgentMode::Primary, None),
        agent("scout", AgentMode::Subagent, None),
        agent("triage", AgentMode::All, Some(false)),
        agent("vault", AgentMode::Primary, Some(true)),
    ]);
    assert_eq!(
        rows,
        vec![
            (
                String::from("build"),
                String::from("build"),
                String::from("build description"),
            ),
            (
                String::from("triage"),
                String::from("triage"),
                String::from("triage description"),
            ),
        ]
    );
}
