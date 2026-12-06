use serde_json::{Value, json};

use super::*;
use crate::turn_gate_fixture::ManagedFixture;

fn managed_agents(fixture: &ManagedFixture) -> String {
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": { "gateway": { "models": { "sonnet": {} } } },
            "agent": {
                "conformance-helper": { "mode": "subagent", "prompt": "Delegated helper." },
                "conformance-lead": { "mode": "primary", "prompt": "Main agent." },
                "conformance-either": { "mode": "all", "prompt": "Either role." }
            }
        })
        .to_string(),
    )
    .expect("managed config");
    fixture.root.join("project").to_string_lossy().to_string()
}

fn turn_as(agent: &str) -> Value {
    json!({
        "agent": agent,
        "model": { "providerId": "gateway", "modelId": "sonnet" },
        "parts": [{ "type": "text", "text": "hello" }]
    })
}

#[test]
fn a_subagent_only_persona_cannot_run_a_turn_as_the_main_agent() {
    let fixture = ManagedFixture::new("agent-mode-subagent", false);
    let directory = managed_agents(&fixture);
    assert_eq!(
        check_prompt(&directory, &turn_as("conformance-helper")),
        Some(Refusal::AgentNotAvailable)
    );
}

#[test]
fn primary_and_any_role_personas_run_a_turn_as_the_main_agent() {
    let fixture = ManagedFixture::new("agent-mode-primary", false);
    let directory = managed_agents(&fixture);
    assert_eq!(check_prompt(&directory, &turn_as("conformance-lead")), None);
    assert_eq!(
        check_prompt(&directory, &turn_as("conformance-either")),
        None
    );
}
