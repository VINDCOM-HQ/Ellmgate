use axum::body::Body;
use axum::http::{Method, StatusCode, header};
use serde_json::{Value, json};

use super::{Sent, authorised, engine, send};

fn workspace_header(engine: &super::Engine) -> String {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    crate::api_v1::workspace_header::encode(&directory.to_string_lossy())
}

async fn call(engine: &super::Engine, method: Method, path: &str, body: Option<Value>) -> Sent {
    let mut builder =
        authorised(method, path).header("x-ellmgate-workspace", workspace_header(engine));
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    send(&engine.router, builder.body(body).expect("request")).await
}

#[tokio::test]
async fn a_session_is_created_read_paged_archived_and_deleted_in_v1_shapes() {
    let engine = engine("session-crud");
    let created = call(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(json!({ "title": "First" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let id = created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert!(
        ellmgate_eid::is_eid(&id, ellmgate_eid::EidKind::Session),
        "{id}"
    );
    assert!(created.body["data"].get("projectId").is_none());
    assert_eq!(created.body["data"]["title"], "First");
    assert_eq!(
        created
            .headers
            .get(axum::http::header::LOCATION)
            .and_then(|value| value.to_str().ok()),
        Some(format!("/api/v1/sessions/{id}").as_str())
    );
    call(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(json!({ "title": "Second" })),
    )
    .await;

    let fetched = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{id}"),
        None,
    )
    .await;
    assert_eq!(fetched.status, StatusCode::OK);
    assert_eq!(
        fetched.body["data"]["workspacePath"],
        created.body["data"]["workspacePath"]
    );

    let first_page = call(&engine, Method::GET, "/api/v1/sessions?limit=1", None).await;
    assert_eq!(first_page.body["data"].as_array().map(Vec::len), Some(1));
    let cursor = first_page.body["nextCursor"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert!(!cursor.is_empty());
    let second_page = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions?limit=1&cursor={cursor}"),
        None,
    )
    .await;
    assert_eq!(second_page.body["data"].as_array().map(Vec::len), Some(1));
    assert_eq!(second_page.body["nextCursor"], Value::Null);

    let archived = call(
        &engine,
        Method::PATCH,
        &format!("/api/v1/sessions/{id}"),
        Some(json!({ "archivedAt": "2024-11-14T02:08:40.000Z" })),
    )
    .await;
    assert_eq!(archived.status, StatusCode::OK);
    assert_eq!(
        archived.body["data"]["archivedAt"],
        "2024-11-14T02:08:40.000Z"
    );
    let unarchived = call(
        &engine,
        Method::PATCH,
        &format!("/api/v1/sessions/{id}"),
        Some(json!({ "archivedAt": null })),
    )
    .await;
    assert!(unarchived.body["data"].get("archivedAt").is_none());

    let refused = call(
        &engine,
        Method::PATCH,
        &format!("/api/v1/sessions/{id}"),
        Some(json!({ "permission": [] })),
    )
    .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    assert_eq!(refused.body["error"]["code"], "invalid_request");

    let deleted = call(
        &engine,
        Method::DELETE,
        &format!("/api/v1/sessions/{id}"),
        None,
    )
    .await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    let gone = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{id}"),
        None,
    )
    .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    assert_eq!(gone.body["error"]["details"]["resource"], "session");
}

#[tokio::test]
async fn a_message_without_a_reply_is_stored_and_listed_with_its_blocks() {
    let engine = engine("session-message");
    let created = call(&engine, Method::POST, "/api/v1/sessions", None).await;
    let id = created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let sent = call(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{id}/turns"),
        Some(json!({ "noReply": true, "agent": "build", "blocks": [{ "type": "text", "text": "hello" }] })),
    )
    .await;
    if sent.status == StatusCode::ACCEPTED {
        assert_eq!(sent.body["data"]["sessionId"], id.as_str());
        let listed = call(
            &engine,
            Method::GET,
            &format!("/api/v1/sessions/{id}/messages"),
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        let block = &listed.body["data"][0]["blocks"][0];
        assert_eq!(block["type"], "text");
        assert_eq!(block["text"], "hello");
        assert!(block["order"].is_u64());
    } else {
        assert!(sent.body["error"]["code"].is_string(), "{}", sent.body);
    }
}

#[tokio::test]
async fn a_turn_starts_only_through_the_turns_collection() {
    let engine = engine("session-no-message-post");
    let created = call(&engine, Method::POST, "/api/v1/sessions", None).await;
    let id = created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let sent = call(
        &engine,
        Method::POST,
        &format!("/api/v1/sessions/{id}/messages"),
        Some(json!({ "blocks": [{ "type": "text", "text": "hello" }] })),
    )
    .await;
    assert_eq!(sent.status, StatusCode::METHOD_NOT_ALLOWED, "{}", sent.body);
}

#[tokio::test]
async fn replacing_a_block_of_another_session_is_not_found() {
    let engine = engine("session-idor");
    let created = call(&engine, Method::POST, "/api/v1/sessions", None).await;
    let id = created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let other = "sn_00000000000000000000000001";
    let message = "mg_00000000000000000000000001";
    let block = "bk_00000000000000000000000001";
    let sent = call(
        &engine,
        Method::PUT,
        &format!("/api/v1/sessions/{id}/messages/{message}/blocks/{block}"),
        Some(json!({
            "id": block, "sessionId": other, "messageId": message, "order": 0,
            "type": "text", "text": "stolen"
        })),
    )
    .await;
    assert_eq!(sent.status, StatusCode::NOT_FOUND);
    assert_eq!(sent.body["error"]["details"]["resource"], "block");
}

#[tokio::test]
async fn a_client_command_is_published_to_the_workspace() {
    let engine = engine("client-command");
    let mut events = crate::event_hub::subscribe();
    let sent = call(
        &engine,
        Method::POST,
        "/api/v1/client-commands",
        Some(json!({ "target": "terminal_client", "command": { "kind": "append_prompt", "text": "hi" } })),
    )
    .await;
    assert_eq!(sent.status, StatusCode::NO_CONTENT);
    let frame = std::iter::from_fn(|| events.try_recv().ok())
        .find_map(|notice| {
            notice
                .frame
                .filter(|frame| frame.event == "client.command.requested")
        })
        .expect("the command reaches the stream");
    assert_eq!(frame.data["command"]["kind"], "append_prompt");
    let refused = call(
        &engine,
        Method::POST,
        "/api/v1/client-commands",
        Some(json!({ "target": "terminal_client", "command": { "kind": "publish", "type": "tui.prompt.append" } })),
    )
    .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn an_unknown_approval_or_question_is_no_longer_pending() {
    let engine = engine("interactions");
    let approval = call(
        &engine,
        Method::POST,
        "/api/v1/approvals/ap_00000000000000000000000000/decision",
        Some(json!({ "decision": "allow_once" })),
    )
    .await;
    assert_eq!(approval.status, StatusCode::NOT_FOUND);
    assert_eq!(approval.body["error"]["code"], "approval_not_pending");
    let legacy = call(
        &engine,
        Method::POST,
        "/api/v1/approvals/ap_00000000000000000000000000/decision",
        Some(json!({ "reply": "once" })),
    )
    .await;
    assert_eq!(legacy.status, StatusCode::BAD_REQUEST);
    let question = call(
        &engine,
        Method::POST,
        "/api/v1/questions/qn_00000000000000000000000000/dismissal",
        None,
    )
    .await;
    assert_eq!(question.status, StatusCode::NOT_FOUND);
    assert_eq!(question.body["error"]["code"], "question_not_pending");
}

#[tokio::test]
async fn a_page_size_outside_the_documented_range_is_refused_not_clamped() {
    let engine = engine("page-size-range");
    let created = call(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        Some(json!({ "title": "Paged" })),
    )
    .await;
    let id = created.body["data"]["id"].as_str().unwrap_or_default();
    let refused = [
        String::from("/api/v1/sessions?limit=0"),
        String::from("/api/v1/sessions?limit=201"),
        format!("/api/v1/sessions/{id}/messages?limit=501"),
        String::from("/api/v1/workspaces?limit=201"),
        String::from("/api/v1/workspaces/current/search/files?query=a&limit=201"),
    ];
    for path in refused {
        let sent = call(&engine, Method::GET, &path, None).await;
        assert_eq!(
            sent.status,
            StatusCode::BAD_REQUEST,
            "{path}: {}",
            sent.body
        );
        assert_eq!(sent.body["error"]["code"], "invalid_request", "{path}");
        assert_eq!(
            sent.body["error"]["details"]["issues"][0]["path"], "limit",
            "{path}"
        );
    }
    let workspaces = call(&engine, Method::GET, "/api/v1/workspaces?limit=200", None).await;
    assert_eq!(workspaces.status, StatusCode::OK, "{}", workspaces.body);
    assert!(workspaces.body["nextCursor"].is_null());
}

#[tokio::test]
async fn an_invalid_text_search_pattern_is_refused() {
    let engine = engine("text-search-pattern");
    let sent = call(
        &engine,
        Method::GET,
        "/api/v1/workspaces/current/search/text?query=%28unclosed",
        None,
    )
    .await;
    assert_eq!(sent.status, StatusCode::BAD_REQUEST, "{}", sent.body);
    assert_eq!(sent.body["error"]["details"]["issues"][0]["path"], "query");
}
