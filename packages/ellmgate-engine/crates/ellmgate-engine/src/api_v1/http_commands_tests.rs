use std::collections::BTreeSet;

use axum::body::Body;
use axum::http::{Method, StatusCode, header};
use serde_json::{Value, json};

use super::{Sent, authorised, engine, send};
use crate::route_catalog::ROUTES;

const KEY_HEADER: &str = "idempotency-key";

fn workspace_header(engine: &super::Engine) -> String {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    crate::api_v1::workspace_header::encode(&directory.to_string_lossy())
}

fn fresh_key() -> String {
    crate::house_headers::request_id().expect("a key is minted")
}

async fn call_with(
    engine: &super::Engine,
    method: Method,
    path: &str,
    key: Option<&str>,
    body: Option<Value>,
) -> Sent {
    let mut builder =
        authorised(method, path).header("x-ellmgate-workspace", workspace_header(engine));
    if let Some(key) = key {
        builder = builder.header(KEY_HEADER, key);
    }
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    send(&engine.router, builder.body(body).expect("request")).await
}

async fn new_session(engine: &super::Engine) -> String {
    let created = call_with(engine, Method::POST, "/api/v1/sessions", None, None).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn location(sent: &Sent) -> Option<String> {
    sent.headers
        .get(header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn error_code(sent: &Sent) -> &str {
    sent.body["error"]["code"].as_str().unwrap_or_default()
}

#[test]
fn the_record_creating_posts_honour_an_idempotency_key() {
    let honoured: BTreeSet<&str> = ROUTES
        .iter()
        .filter(|spec| spec.idempotent)
        .map(|spec| spec.operation_id)
        .collect();
    assert_eq!(
        honoured,
        BTreeSet::from([
            "createWorktree",
            "createSession",
            "forkSession",
            "createCheckpoint",
            "startTurn",
            "startImprovement",
            "runSlashCommand",
            "runShellCommand",
            "compactSession",
            "createSessionExport",
        ])
    );
}

#[tokio::test]
async fn a_replayed_create_answers_200_with_the_original_body_and_location() {
    let engine = engine("idempotent-replay");
    let key = fresh_key();
    let body = json!({ "title": "Replayed" });
    let first = call_with(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(&key),
        Some(body.clone()),
    )
    .await;
    assert_eq!(first.status, StatusCode::CREATED, "{}", first.body);
    let replay = call_with(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(&key),
        Some(body),
    )
    .await;
    assert_eq!(replay.status, StatusCode::OK, "{}", replay.body);
    assert_eq!(replay.body, first.body);
    assert!(location(&first).is_some());
    assert_eq!(location(&replay), location(&first));
    let listed = call_with(&engine, Method::GET, "/api/v1/sessions", None, None).await;
    let titled = listed.body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| session["title"] == "Replayed")
        .count();
    assert_eq!(titled, 1, "{}", listed.body);
}

#[tokio::test]
async fn a_reused_key_with_a_different_body_is_refused() {
    let engine = engine("idempotent-reused");
    let key = fresh_key();
    let first = call_with(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(&key),
        Some(json!({ "title": "One" })),
    )
    .await;
    assert_eq!(first.status, StatusCode::CREATED, "{}", first.body);
    let reused = call_with(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(&key),
        Some(json!({ "title": "Two" })),
    )
    .await;
    assert_eq!(reused.status, StatusCode::CONFLICT, "{}", reused.body);
    assert_eq!(error_code(&reused), "idempotency_key_reused");
}

#[tokio::test]
async fn a_malformed_idempotency_key_is_an_invalid_request() {
    let engine = engine("idempotent-malformed");
    for key in ["short", "has spaces in the key value", &"k".repeat(129)] {
        let sent = call_with(&engine, Method::POST, "/api/v1/sessions", Some(key), None).await;
        assert_eq!(sent.status, StatusCode::BAD_REQUEST, "{key}: {}", sent.body);
        assert_eq!(error_code(&sent), "invalid_request", "{key}");
    }
}

#[tokio::test]
async fn a_failed_command_releases_its_key() {
    let engine = engine("idempotent-release");
    let key = fresh_key();
    let path = "/api/v1/sessions/sn_01jcz8k3m5n6p7q8r9s0t00009/forks";
    let first = call_with(&engine, Method::POST, path, Some(&key), Some(json!({}))).await;
    assert_eq!(first.status, StatusCode::NOT_FOUND, "{}", first.body);
    let second = call_with(&engine, Method::POST, path, Some(&key), Some(json!({}))).await;
    assert_eq!(second.status, StatusCode::NOT_FOUND, "{}", second.body);
}

#[tokio::test]
async fn a_shell_command_is_accepted_and_finishes_on_the_event_stream() {
    let engine = engine("shell-accepted");
    let session = new_session(&engine).await;
    let sent = call_with(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{session}/shell-commands"),
        Some(&fresh_key()),
        Some(json!({ "agent": "build", "command": "echo accepted" })),
    )
    .await;
    assert_eq!(sent.status, StatusCode::ACCEPTED, "{}", sent.body);
    assert_eq!(sent.body["data"]["sessionId"], session.as_str());
    let message = sent.body["data"]["messageId"].as_str().unwrap_or_default();
    assert!(
        ellmgate_eid::is_eid(message, ellmgate_eid::EidKind::Message),
        "{}",
        sent.body
    );
}

#[tokio::test]
async fn a_compaction_is_accepted_with_the_id_of_its_turn() {
    let _managed = crate::turn_gate_fixture::ManagedFixture::new("compaction-accepted", false);
    let engine = engine("compaction-accepted");
    let session = new_session(&engine).await;
    let sent = call_with(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{session}/compactions"),
        Some(&fresh_key()),
        Some(json!({ "providerId": "gateway", "modelId": "sonnet" })),
    )
    .await;
    assert_eq!(sent.status, StatusCode::ACCEPTED, "{}", sent.body);
    assert_eq!(sent.body["data"]["sessionId"], session.as_str());
    let message = sent.body["data"]["messageId"].as_str().unwrap_or_default();
    assert!(
        ellmgate_eid::is_eid(message, ellmgate_eid::EidKind::Message),
        "{}",
        sent.body
    );
}

#[tokio::test]
async fn a_checkpoint_answers_201_with_its_location_or_422_when_nothing_can_be_captured() {
    let engine = engine("checkpoint-created");
    let session = new_session(&engine).await;
    let sent = call_with(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{session}/checkpoints"),
        None,
        Some(json!({ "messageId": "mg_01jcz8k3m5n6p7q8r9s0t00002", "name": "x" })),
    )
    .await;
    match sent.status {
        StatusCode::CREATED => {
            let id = sent.body["data"]["id"].as_str().unwrap_or_default();
            assert_eq!(
                location(&sent),
                Some(format!("/api/v1/sessions/{session}/checkpoints/{id}"))
            );
        }
        StatusCode::UNPROCESSABLE_ENTITY => {
            assert_eq!(error_code(&sent), "checkpoint_unavailable", "{}", sent.body);
        }
        other => panic!("unexpected {other}: {}", sent.body),
    }
}

#[test]
fn a_created_reply_names_the_new_item_with_encoded_segments() {
    let response = crate::api_v1::body::created(
        &["workspaces", "current", "worktrees", "feature/a b"],
        json!({ "name": "feature/a b" }),
    );
    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(
        response
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok()),
        Some("/api/v1/workspaces/current/worktrees/feature%2Fa%20b")
    );
}
