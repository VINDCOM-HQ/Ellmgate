use super::runs::{children_of, drive_root};
use super::*;

fn input_tokens(usage: &Value) -> u64 {
    usage["tokens"]["input"].as_u64().unwrap_or_default()
}

fn usage_of(live: &live::Live, session_id: &str) -> Value {
    session::session_record(&live.world.state, &live.world.directory, session_id)
        .map(|record| record["usage"].clone())
        .unwrap_or(Value::Null)
}

#[tokio::test(flavor = "current_thread")]
async fn a_finished_sub_agent_rolls_its_usage_up_to_the_root() {
    let script = Script::new(vec![
        Step::Call(call(
            "task",
            json!({ "subagent_type": "general", "prompt": "work", "description": "metered" }),
        )),
        Step::Text,
        Step::Text,
    ]);
    let live = live("phase2-usage-roll-up", Model::Metered(script), json!({})).await;
    let (root, _) = live.ask_root("build", "delegate");
    drive_root(&live, &root).await;
    let child = children_of(&live.world, &root)
        .pop()
        .unwrap_or_else(|| panic!("the sub-agent session exists"));
    let child_usage = usage_of(&live, &child);
    assert_eq!(input_tokens(&child_usage["own"]), 200, "{child_usage}");
    assert_eq!(child_usage["own"], child_usage["subtree"], "{child_usage}");
    let partial = usage_of(&live, &root);
    assert!(
        input_tokens(&partial["subtree"]) >= 200,
        "the child's usage reached the root when it finished: {partial}"
    );
    crate::run_usage::roll_up(&live.world.state, &live.world.directory, &root);
    let root_usage = usage_of(&live, &root);
    assert_eq!(input_tokens(&root_usage["own"]), 400, "{root_usage}");
    assert_eq!(input_tokens(&root_usage["subtree"]), 600, "{root_usage}");
    assert_eq!(
        input_tokens(&root_usage["byPersona"]["build"]),
        400,
        "{root_usage}"
    );
    assert_eq!(
        input_tokens(&root_usage["byPersona"]["general"]),
        200,
        "{root_usage}"
    );
    let record = session::session_record(&live.world.state, &live.world.directory, &child)
        .unwrap_or_else(|| panic!("the child record exists"));
    assert!(
        crate::delegation::sealed(&live.world.state, &record),
        "the usage sits outside the sealed fields"
    );
    assert!(record["delegation"].get("usage").is_none());
}

fn metered_provider() -> Value {
    json!({ "provider": { "meter": {
        "defaultModel": "meter-1",
        "models": { "meter-1": { "cost": { "input": 10.0, "output": 20.0 } } },
    } } })
}

fn step_finish_costs(live: &live::Live, session_id: &str) -> (f64, Vec<f64>) {
    let mut turn_cost = 0.0;
    let mut step_costs = Vec::new();
    for message in session::assemble_messages(&live.world.state, &live.world.directory, session_id)
    {
        if message["info"]["role"] != "assistant" {
            continue;
        }
        turn_cost += message["info"]["cost"].as_f64().unwrap_or_default();
        let parts = message["parts"].as_array().cloned().unwrap_or_default();
        step_costs.extend(
            parts
                .iter()
                .filter(|part| part["type"] == "step-finish")
                .map(|part| part["cost"].as_f64().unwrap_or(-1.0)),
        );
    }
    (turn_cost, step_costs)
}

#[tokio::test(flavor = "current_thread")]
async fn each_step_finish_carries_its_own_cost_and_the_turn_cost_is_their_sum() {
    let script = Script::new(vec![
        Step::Call(call("glob", json!({ "pattern": "*.nothing" }))),
        Step::Text,
    ]);
    let live = live(
        "s1-usage-step-cost",
        Model::Metered(script),
        metered_provider(),
    )
    .await;
    let (root, _) = live.ask_root("build", "work");
    drive_root(&live, &root).await;
    let (turn_cost, step_costs) = step_finish_costs(&live, &root);
    assert_eq!(step_costs.len(), 2, "{step_costs:?}");
    assert!(step_costs.iter().all(|cost| *cost > 0.0), "{step_costs:?}");
    let summed: f64 = step_costs.iter().sum();
    assert!(turn_cost > 0.0);
    assert!((summed - turn_cost).abs() < 1e-9, "{summed} != {turn_cost}");
}

#[tokio::test(flavor = "current_thread")]
async fn a_root_turn_reaches_its_own_usage_when_it_ends() {
    let script = Script::new(vec![
        Step::Call(call("glob", json!({ "pattern": "*.nothing" }))),
        Step::Text,
    ]);
    let live = live(
        "s1-usage-root-own",
        Model::Metered(script),
        metered_provider(),
    )
    .await;
    let (root, _) = live.ask_root("build", "work");
    drive_root(&live, &root).await;
    let (turn_cost, _) = step_finish_costs(&live, &root);
    let usage = usage_of(&live, &root);
    assert!(input_tokens(&usage["own"]) > 0, "{usage}");
    assert_eq!(usage["own"], usage["subtree"], "{usage}");
    let own_cost = usage["own"]["cost"].as_f64().unwrap_or_default();
    assert!(
        own_cost > 0.0 && (own_cost - turn_cost).abs() < 1e-9,
        "{usage}"
    );
}
