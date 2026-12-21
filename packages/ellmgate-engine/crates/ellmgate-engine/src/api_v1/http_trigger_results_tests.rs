use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use super::Engine;
use super::sub_agents::{call, directory, root, sub_agent};
use crate::harness_triggers::history;

const ALLOWED: [&str; 11] = [
    "resultId",
    "sessionId",
    "rootSessionId",
    "event",
    "action",
    "name",
    "outcome",
    "exitCode",
    "childSessionId",
    "createdAt",
    "messageId",
];

fn message(engine: &Engine, session_id: &str, role: &str, created: u64) -> String {
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    let info = json!({
        "id": id,
        "sessionId": session_id,
        "role": role,
        "agent": "build",
        "time": { "created": created },
    });
    crate::session::update_message(&engine.state, &directory(engine), &info);
    id
}

fn ran(engine: &Engine, session_id: &str, script: &str, exit: Option<i32>, created: u64) -> String {
    let after = message(engine, session_id, "assistant", created - 1);
    let run = history::script_run(&after, session_id, script, exit, created);
    feedback(engine, session_id, run.record, created);
    after
}

fn feedback(engine: &Engine, session_id: &str, record: Value, created: u64) {
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    let info = json!({
        "id": id,
        "sessionId": session_id,
        "role": "user",
        "agent": "build",
        "time": { "created": created },
        (history::FIELD): record,
    });
    crate::session::update_message(&engine.state, &directory(engine), &info);
    let part = json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": id,
        "sessionId": session_id,
        "type": "text",
        "text": "SECRET-OUTPUT printed by the check",
        "synthetic": true,
    });
    crate::session::update_part(&engine.state, &directory(engine), &part, None);
}

async fn listed(engine: &Engine, session_id: &str) -> super::Sent {
    call(
        engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}/trigger-results"),
        None,
    )
    .await
}

fn field<'a>(results: &'a [Value], key: &str) -> Vec<&'a str> {
    results
        .iter()
        .map(|result| result[key].as_str().unwrap_or_default())
        .collect()
}

#[tokio::test]
async fn trigger_results_cover_the_session_and_its_sub_agents_oldest_first() {
    let engine = engine_for("trigger-results-tree");
    let root_id = root(&engine).await;
    let child = sub_agent(&engine, &root_id, &root_id, &[]);
    let late = ran(&engine, &root_id, "test", Some(1), 3_000);
    let early = ran(&engine, &root_id, "lint", None, 1_000);
    let middle = ran(&engine, &child, "typecheck", None, 2_000);

    let sent = listed(&engine, &root_id).await;

    assert_eq!(sent.status, StatusCode::OK, "{}", sent.body);
    assert!(!sent.body.to_string().contains("SECRET"), "{}", sent.body);
    let results = sent.body["data"].as_array().cloned().unwrap_or_default();
    assert_eq!(field(&results, "name"), ["lint", "typecheck", "test"]);
    assert_eq!(
        field(&results, "sessionId"),
        [root_id.as_str(), child.as_str(), root_id.as_str()]
    );
    assert_eq!(
        field(&results, "messageId"),
        [early.as_str(), middle.as_str(), late.as_str()]
    );
    assert_eq!(results[0]["createdAt"], "1970-01-01T00:00:01.000Z");
    assert_eq!(results[0]["outcome"], "passed");
    assert!(results[0].get("rootSessionId").is_none(), "{}", results[0]);
    assert_eq!(results[1]["rootSessionId"], root_id.as_str());
    assert_eq!(results[2]["outcome"], "failed");
    assert_eq!(results[2]["exitCode"], 1);
    for result in &results {
        let keys = result
            .as_object()
            .map(|map| map.keys().cloned().collect::<Vec<_>>());
        assert!(
            keys.unwrap_or_default()
                .iter()
                .all(|key| ALLOWED.contains(&key.as_str())),
            "{result}"
        );
    }

    let from_child = listed(&engine, &child).await;
    assert_eq!(from_child.status, StatusCode::OK, "{}", from_child.body);
    assert_eq!(
        from_child.body["data"],
        json!([results[1].clone()]),
        "{}",
        from_child.body
    );
}

#[tokio::test]
async fn a_result_of_a_running_step_is_listed_once_before_and_after_it_is_stored() {
    let engine = engine_for("trigger-results-mid-step");
    let root_id = root(&engine).await;
    let after = message(&engine, &root_id, "assistant", 900);
    let run = history::script_run(&after, &root_id, "lint", Some(2), 1_000);
    let mut step = crate::harness_triggers::in_flight::StepResults::new(&root_id);
    step.hold(&run.result_id, run.held.clone());

    let mid_step = listed(&engine, &root_id).await;
    assert_eq!(mid_step.status, StatusCode::OK, "{}", mid_step.body);
    let expected = json!([{
        "resultId": run.result_id,
        "sessionId": root_id,
        "event": "before_finish",
        "action": "run_script",
        "name": "lint",
        "outcome": "failed",
        "exitCode": 2,
        "createdAt": "1970-01-01T00:00:01.000Z",
        "messageId": after,
    }]);
    assert_eq!(mid_step.body["data"], expected, "{}", mid_step.body);

    feedback(&engine, &root_id, run.record.clone(), 1_100);
    let stored_and_held = listed(&engine, &root_id).await;
    assert_eq!(stored_and_held.body["data"], expected);

    drop(step);
    let stored = listed(&engine, &root_id).await;
    assert_eq!(stored.body["data"], expected);
}

#[tokio::test]
async fn a_session_without_trigger_results_lists_none() {
    let engine = engine_for("trigger-results-empty");
    let root_id = root(&engine).await;
    message(&engine, &root_id, "assistant", 10);
    let sent = listed(&engine, &root_id).await;
    assert_eq!(sent.status, StatusCode::OK, "{}", sent.body);
    assert_eq!(sent.body, json!({ "data": [] }));
}

#[tokio::test]
async fn an_unknown_or_foreign_session_is_not_found() {
    let engine = engine_for("trigger-results-foreign");
    let root_id = root(&engine).await;
    ran(&engine, &root_id, "lint", None, 1_000);
    let unknown = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    let missing = listed(&engine, &unknown).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND, "{}", missing.body);
    assert_eq!(missing.body["error"]["code"], "not_found");

    let other = engine.root.join("other");
    std::fs::create_dir_all(other.join(".git")).expect("other workspace");
    std::fs::write(other.join(".git").join("ellmgate"), "b2".repeat(20)).expect("project id");
    let header = crate::api_v1::workspace_header::encode(&other.to_string_lossy());
    let request = super::authorised(
        Method::GET,
        &format!("/api/v1/sessions/{root_id}/trigger-results"),
    )
    .header("x-ellmgate-workspace", header)
    .body(axum::body::Body::empty())
    .expect("request");
    let foreign = super::send(&engine.router, request).await;
    assert_eq!(foreign.status, StatusCode::NOT_FOUND, "{}", foreign.body);
    assert_eq!(foreign.body["error"]["code"], "not_found");
    assert!(
        !foreign.body.to_string().contains("lint"),
        "{}",
        foreign.body
    );
}

fn engine_for(label: &str) -> Engine {
    let engine = super::engine(label);
    let home = engine.root.join("workspace");
    std::fs::create_dir_all(home.join(".git")).expect("home workspace");
    std::fs::write(home.join(".git").join("ellmgate"), "a1".repeat(20)).expect("project id");
    engine
}
