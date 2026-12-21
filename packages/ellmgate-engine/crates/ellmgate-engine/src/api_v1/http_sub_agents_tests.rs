use axum::body::Body;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use super::{Engine, Sent, authorised, engine, send};

pub(super) fn directory(engine: &Engine) -> String {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    directory.to_string_lossy().into_owned()
}

pub(super) async fn call(engine: &Engine, method: Method, path: &str, body: Option<Value>) -> Sent {
    let header = crate::api_v1::workspace_header::encode(&directory(engine));
    let builder = authorised(method, path).header("x-ellmgate-workspace", header);
    let (builder, body) = match body {
        Some(value) => (
            builder.header(axum::http::header::CONTENT_TYPE, "application/json"),
            Body::from(value.to_string()),
        ),
        None => (builder, Body::empty()),
    };
    send(&engine.router, builder.body(body).expect("request")).await
}

pub(super) async fn root(engine: &Engine) -> String {
    let created = call(
        engine,
        Method::POST,
        "/api/v1/sessions",
        Some(json!({ "title": "Root" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

pub(super) fn sub_agent(engine: &Engine, parent: &str, root: &str, scope: &[&str]) -> String {
    let directory = directory(engine);
    let project = crate::project::resolve_project_id(&directory);
    let scope: Vec<String> = scope.iter().map(|entry| entry.to_string()).collect();
    let permission = crate::delegation::scoped(json!([]), &scope, &directory);
    let record = crate::session::create_delegated_session(
        &engine.state,
        &directory,
        &project,
        parent,
        format!("Work for {parent}"),
        permission,
        crate::delegation::delegation_record(
            "build",
            None,
            Some(crate::delegation::Position { root, depth: 1 }),
        ),
    );
    record["id"].as_str().unwrap_or_default().to_string()
}

fn reply(engine: &Engine, session_id: &str, agent: &str, extra: Value) {
    let mut info = json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Message),
        "sessionId": session_id,
        "role": "assistant",
        "agent": agent,
        "cost": 0.25,
        "time": { "created": 1, "completed": 2 },
    });
    if let (Value::Object(map), Value::Object(more)) = (&mut info, extra) {
        map.extend(more);
    }
    crate::session::update_message(&engine.state, &directory(engine), &info);
}

fn run<'a>(body: &'a Value, session_id: &str) -> &'a Value {
    body["data"]
        .as_array()
        .and_then(|runs| runs.iter().find(|run| run["sessionId"] == session_id))
        .unwrap_or_else(|| panic!("{session_id} is listed in {body}"))
}

#[tokio::test]
async fn the_tree_lists_every_sub_agent_with_its_status_scope_and_cost() {
    let engine = engine("sub-agent-tree");
    let root_id = root(&engine).await;
    let writer = sub_agent(&engine, &root_id, &root_id, &["src/**"]);
    let finder = sub_agent(&engine, &writer, &root_id, &[]);
    let broken = sub_agent(&engine, &root_id, &root_id, &[]);
    let live = sub_agent(&engine, &root_id, &root_id, &[]);
    let abandoned = sub_agent(&engine, &root_id, &root_id, &[]);
    reply(&engine, &writer, "general", json!({}));
    reply(
        &engine,
        &finder,
        "explore",
        json!({ "error": { "name": crate::turn_gate::TURN_CANCELLED_ERROR_NAME, "data": {} } }),
    );
    reply(
        &engine,
        &broken,
        "general",
        json!({ "error": { "name": "TurnFailed", "data": { "message": "boom" } } }),
    );
    crate::run_usage::roll_up(&engine.state, &directory(&engine), &finder);
    let admitted = crate::delegation::slots::admit_for_tests(&root_id, Some(&live))
        .unwrap_or_else(|refusal| panic!("admitted: {refusal:?}"));
    crate::session::set_status(&directory(&engine), &live, "busy");

    let listed = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{root_id}/sub-agents"),
        None,
    )
    .await;
    crate::session::set_status(&directory(&engine), &live, "idle");
    drop(admitted);

    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    let order: Vec<&str> = listed.body["data"]
        .as_array()
        .map(|runs| {
            runs.iter()
                .filter_map(|run| run["sessionId"].as_str())
                .collect()
        })
        .unwrap_or_default();
    assert_eq!(
        order,
        [
            writer.as_str(),
            finder.as_str(),
            broken.as_str(),
            live.as_str(),
            abandoned.as_str()
        ]
    );
    let writer_run = run(&listed.body, &writer);
    assert_eq!(writer_run["parentId"], root_id.as_str());
    assert_eq!(writer_run["agent"], "general");
    assert_eq!(writer_run["status"], "finished");
    assert_eq!(writer_run["scope"], json!(["src/**"]));
    assert_eq!(writer_run["usage"]["subtree"]["costUsd"], 0.5);
    let finder_run = run(&listed.body, &finder);
    assert_eq!(finder_run["parentId"], writer.as_str());
    assert_eq!(finder_run["status"], "stopped");
    assert!(finder_run.get("scope").is_none());
    assert_eq!(run(&listed.body, &broken)["status"], "failed");
    assert_eq!(run(&listed.body, &live)["status"], "running");
    assert_eq!(run(&listed.body, &abandoned)["status"], "stopped");
    assert!(run(&listed.body, &abandoned).get("agent").is_none());

    let usage = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{root_id}"),
        None,
    )
    .await;
    assert_eq!(usage.body["data"]["usage"]["subtree"]["costUsd"], 0.5);
    let personas: Vec<&str> = usage.body["data"]["usage"]["byPersona"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item["persona"].as_str())
                .collect()
        })
        .unwrap_or_default();
    assert_eq!(personas, ["explore", "general"]);
}

#[tokio::test]
async fn a_session_without_sub_agents_lists_none_and_an_unknown_session_is_not_found() {
    let engine = engine("sub-agent-empty");
    let root_id = root(&engine).await;
    let listed = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{root_id}/sub-agents"),
        None,
    )
    .await;
    assert_eq!(listed.status, StatusCode::OK);
    assert_eq!(listed.body, json!({ "data": [] }));
    let unknown = crate::id_mint::mint_string(crate::id_mint::EidKind::Session);
    let missing = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{unknown}/sub-agents"),
        None,
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
}
