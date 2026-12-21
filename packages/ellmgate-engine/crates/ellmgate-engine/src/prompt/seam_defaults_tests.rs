use std::sync::Arc;

use super::step_usage::StepUsage;
use super::*;

const AGENTS: [&str; 2] = ["custom-helper", "unknown-agent"];

fn scratch(name: &str) -> (ellmgate_safe_remove::ScratchDir, String) {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    let directory = dunce::simplified(scratch.path())
        .to_string_lossy()
        .replace('\\', "/");
    (scratch, directory)
}

fn wire(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).unwrap_or_else(|error| panic!("{error}"))
}

fn names(defs: &[Value]) -> Vec<String> {
    defs.iter().map(|def| tool_name(def).to_string()).collect()
}

#[test]
fn a_built_in_harness_narrows_the_turn_tools_and_keeps_their_order() {
    let (_scratch, directory) = scratch("seam-builtin-tools");
    let inventory = crate::mcp_client::Inventory::empty(Arc::new(crate::clock::SystemClock));
    let before = names(&assembled_tools(&directory, &inventory, None).tool_defs);
    let build = names(&turn_tools(&directory, "build", &inventory, None).tool_defs);
    assert_eq!(build, before);
    let plan = names(&turn_tools(&directory, "plan", &inventory, None).tool_defs);
    let expected: Vec<String> = before
        .iter()
        .filter(|name| {
            crate::harness::builtin("plan")
                .and_then(|harness| harness.definition.tool_set.clone())
                .is_some_and(|set| set.contains(name))
        })
        .cloned()
        .collect();
    assert_eq!(plan, expected);
    assert!(!plan.contains(&String::from("office_write")));
}

#[test]
fn the_seam_defaults_offer_exactly_the_tools_offered_before() {
    let (_scratch, directory) = scratch("seam-offered-tools");
    let inventory = crate::mcp_client::Inventory::empty(Arc::new(crate::clock::SystemClock));
    for client in [None, Some(ellmgate_engine_config::ClientApp::Desktop)] {
        let before = assembled_tools(&directory, &inventory, client);
        for agent in AGENTS {
            let after = turn_tools(&directory, agent, &inventory, client);
            assert_eq!(wire(&after.tool_defs), wire(&before.tool_defs), "{agent}");
            assert_eq!(after.declarative_keys, before.declarative_keys, "{agent}");
            assert_eq!(after.mcp_keys, before.mcp_keys, "{agent}");
        }
    }
}

#[test]
fn the_seam_defaults_leave_the_system_prompt_byte_for_byte_unchanged() {
    let (scratch, directory) = scratch("seam-system-prompt");
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(scratch.path().join("storage")),
    };
    let session_id = "seam-system-prompt-session";
    let mut clock = crate::turn_timing::PhaseClock::start("turn", session_id);
    for agent in AGENTS {
        for agent_prompt in [None, Some("Review the change and report findings.")] {
            let after = turn_system_prompt(
                &state,
                TurnPromptScope {
                    session_id,
                    model_id: "gpt-5",
                    provider_id: "openai",
                    directory: &directory,
                    cwd: &directory,
                    agent,
                    agent_prompt,
                    offered: &std::collections::HashSet::new(),
                },
                &mut clock,
            );
            let before = crate::system_prompt::with_memory_block(
                crate::system_prompt::build(
                    session_id,
                    "gpt-5",
                    "openai",
                    &directory,
                    &directory,
                    crate::project::is_git(&directory),
                    agent_prompt,
                ),
                crate::memory::system_prompt_block(&state.storage, &directory),
            );
            assert_eq!(wire(&after), wire(&before), "{agent}");
        }
    }
}

fn step_tokens(input: u64, output: u64, read: u64, write: u64) -> Value {
    json!({ "input": input, "output": output, "reasoning": 0, "cache": { "read": read, "write": write } })
}

#[test]
fn step_usage_keeps_the_turn_totals_of_before() {
    let cost_table =
        json!({ "input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75 });
    let steps = [
        step_tokens(1_000, 200, 0, 0),
        step_tokens(1_500, 50, 400, 10),
        step_tokens(30, 7, 0, 0),
    ];
    let mut usage = StepUsage::default();
    let mut before_cost = 0.0f64;
    let mut before_tokens = zero_tokens();
    let (cost, tokens) = usage.totals();
    assert_eq!(wire(&json!(cost)), wire(&json!(before_cost)));
    assert_eq!(wire(tokens), wire(&before_tokens));
    for step in &steps {
        before_tokens = step.clone();
        before_cost += compute_cost(&cost_table, step);
        let step_cost = usage.record(&cost_table, step);
        assert_eq!(
            wire(&json!(step_cost)),
            wire(&json!(compute_cost(&cost_table, step)))
        );
        let (cost, tokens) = usage.totals();
        assert_eq!(wire(&json!(cost)), wire(&json!(before_cost)));
        assert_eq!(wire(tokens), wire(&before_tokens));
    }
}
