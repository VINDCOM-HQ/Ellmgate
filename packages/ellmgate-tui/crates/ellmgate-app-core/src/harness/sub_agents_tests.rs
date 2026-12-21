use ellmgate_engine_api::sub_agent::{SubAgentRun, SubAgentStatus};

use super::sub_agents::{rows, waiting_count};

pub(crate) fn tree() -> Vec<SubAgentRun> {
    serde_json::from_str(include_str!(
        "../../../../../engine-api-rs/tests/fixtures/SubAgentRunList.tree.json"
    ))
    .map(|list: ellmgate_engine_api::sub_agent::SubAgentRunList| list.data)
    .expect("tree fixture")
}

#[test]
fn children_are_indented_under_their_parents() {
    let rows = rows("sn_root", &tree());
    assert_eq!(rows.len(), 3);
    assert_eq!((rows[0].depth, rows[1].depth, rows[2].depth), (0, 1, 0));
    assert_eq!(
        rows[0].label(),
        "⚠ general · Fix the parser (@general subagent)"
    );
    assert_eq!(
        rows[1].label(),
        "  ✔ explore · Find the callers (@explore subagent)"
    );
    assert_eq!(rows[0].detail(), "waiting on you · $0.0200 · src/parser/**");
}

#[test]
fn an_improvement_attempt_without_an_agent_is_named_by_its_attempt() {
    let rows = rows("sn_root", &tree());
    assert_eq!(rows[2].name, "Improvement attempt 1");
    assert_eq!(rows[2].status, SubAgentStatus::Queued);
    assert_eq!(rows[2].detail(), "queued");
}

#[test]
fn waiting_sub_agents_are_counted() {
    assert_eq!(waiting_count(&tree()), 1);
}
