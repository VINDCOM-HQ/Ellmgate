use axum::body::Body;
use axum::http::{Method, StatusCode, header};
use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::session::PolicyHoldReason;
use serde_json::{Value, json};

use super::{Engine, Sent, authorised, engine, send};
use crate::policy_block::TurnEnd;

fn workspace_dir(engine: &Engine) -> String {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    directory.to_string_lossy().into_owned()
}

async fn call(engine: &Engine, method: Method, path: &str, body: Option<Value>) -> Sent {
    let encoded = crate::api_v1::workspace_header::encode(&workspace_dir(engine));
    let mut builder = authorised(method, path).header("x-ellmgate-workspace", encoded);
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    send(&engine.router, builder.body(body).expect("request")).await
}

async fn new_session(engine: &Engine) -> String {
    let created = call(
        engine,
        Method::POST,
        "/api/v1/sessions",
        Some(json!({ "title": "Policy" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

async fn start_turn(engine: &Engine, session_id: &str) -> Sent {
    call(
        engine,
        Method::POST,
        &format!("/api/v1/sessions/{session_id}/turns"),
        Some(json!({ "blocks": [{ "type": "text", "text": "carry on" }] })),
    )
    .await
}

#[tokio::test]
async fn a_session_limit_hold_refuses_new_turns_until_the_person_acknowledges_it() {
    let engine = engine("policy-hold");
    let session_id = new_session(&engine).await;
    crate::policy_block::finish(
        &engine.state,
        &workspace_dir(&engine),
        &session_id,
        "mg_01jcz8k3m5n6p7q8r9s0t00001",
        TurnEnd {
            reason: PolicyHoldReason::SessionLimit,
            class: RefusalClass::FileDelete,
        },
    );

    let held = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}"),
        None,
    )
    .await;
    let hold = &held.body["data"]["policyHold"];
    assert_eq!(hold["class"], "file_delete", "{}", held.body);
    assert_eq!(hold["reason"], "session_limit");
    assert_eq!(hold["acknowledgementRequired"], true);
    assert!(hold["heldAt"].as_str().is_some_and(|at| at.ends_with('Z')));

    let refused = start_turn(&engine, &session_id).await;
    assert_eq!(refused.status, StatusCode::CONFLICT, "{}", refused.body);
    assert_eq!(refused.body["error"]["code"], "policy_hold");

    let acknowledged = call(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{session_id}/policy-hold/acknowledgement"),
        None,
    )
    .await;
    assert_eq!(acknowledged.status, StatusCode::NO_CONTENT);

    let cleared = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}"),
        None,
    )
    .await;
    assert!(cleared.body["data"].get("policyHold").is_none());
    let retried = start_turn(&engine, &session_id).await;
    assert_ne!(
        retried.body["error"]["code"], "policy_hold",
        "{}",
        retried.body
    );
}

#[tokio::test]
async fn a_turn_ended_hold_does_not_need_acknowledging_and_clears_on_the_next_turn() {
    let engine = engine("policy-turn-ended");
    let session_id = new_session(&engine).await;
    let directory = workspace_dir(&engine);
    crate::policy_block::finish(
        &engine.state,
        &directory,
        &session_id,
        "mg_01jcz8k3m5n6p7q8r9s0t00002",
        TurnEnd {
            reason: PolicyHoldReason::PolicyBlocked,
            class: RefusalClass::Opaque,
        },
    );
    let held = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}"),
        None,
    )
    .await;
    assert_eq!(held.body["data"]["policyHold"]["reason"], "policy_blocked");
    assert_eq!(
        held.body["data"]["policyHold"]["acknowledgementRequired"],
        false
    );
    assert!(!crate::policy_block::acknowledgement_pending(
        &engine.state,
        &directory,
        &session_id
    ));
    crate::policy_block::begin_turn(&engine.state, &directory, &session_id);
    let next = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}"),
        None,
    )
    .await;
    assert!(
        next.body["data"].get("policyHold").is_none(),
        "{}",
        next.body
    );
}

#[tokio::test]
async fn acknowledging_an_unknown_session_is_not_found() {
    let engine = engine("policy-hold-missing");
    let sent = call(
        &engine,
        Method::POST,
        "/api/v1/sessions/sn_01jcz8k3m5n6p7q8r9s0t00009/policy-hold/acknowledgement",
        None,
    )
    .await;
    assert_eq!(sent.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_person_lists_and_stops_a_sessions_background_process() {
    let engine = engine("background-processes");
    let session_id = new_session(&engine).await;
    let survivors = crate::background_processes::tests_support::detached_survivors();
    let kept = crate::background_processes::record(&session_id, "Start the dev server", survivors);
    let crate::background_processes::Recorded::Kept { id } = kept else {
        panic!("the first background process is kept");
    };

    let listed = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}/background-processes"),
        None,
    )
    .await;
    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    assert_eq!(listed.body["data"][0]["id"], id.as_str());
    assert_eq!(
        listed.body["data"][0]["description"],
        "Start the dev server"
    );
    assert_eq!(listed.body["data"][0]["sessionId"], session_id.as_str());

    let other = new_session(&engine).await;
    let foreign = call(
        &engine,
        Method::DELETE,
        &format!("/api/v1/sessions/{other}/background-processes/{id}"),
        None,
    )
    .await;
    assert_eq!(foreign.status, StatusCode::NOT_FOUND);

    let stopped = call(
        &engine,
        Method::DELETE,
        &format!("/api/v1/sessions/{session_id}/background-processes/{id}"),
        None,
    )
    .await;
    assert_eq!(stopped.status, StatusCode::NO_CONTENT);
    let after = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session_id}/background-processes"),
        None,
    )
    .await;
    assert_eq!(after.body["data"], json!([]));
    let again = call(
        &engine,
        Method::DELETE,
        &format!("/api/v1/sessions/{session_id}/background-processes/{id}"),
        None,
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);
    assert_eq!(
        again.body["error"]["details"]["resource"],
        "background_process"
    );
}
