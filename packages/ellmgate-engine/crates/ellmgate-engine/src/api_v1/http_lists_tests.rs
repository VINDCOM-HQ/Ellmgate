use axum::body::Body;
use axum::http::{Method, StatusCode};
use serde_json::Value;

use super::{Sent, authorised, engine, send};

fn workspace_header(engine: &super::Engine) -> String {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    crate::api_v1::workspace_header::encode(&directory.to_string_lossy())
}

async fn get(engine: &super::Engine, path: &str) -> Sent {
    let request = authorised(Method::GET, path)
        .header("x-ellmgate-workspace", workspace_header(engine))
        .body(Body::empty())
        .expect("request");
    send(&engine.router, request).await
}

const PAGED_LISTS: [&str; 2] = ["/api/v1/workspaces/current/worktrees", "/api/v1/terminals"];

#[tokio::test]
async fn worktrees_and_terminals_page_with_a_cursor() {
    let engine = engine("stored-lists-page");
    for path in PAGED_LISTS {
        let sent = get(&engine, &format!("{path}?limit=200")).await;
        assert_eq!(sent.status, StatusCode::OK, "{path}: {}", sent.body);
        assert!(sent.body["data"].is_array(), "{path}: {}", sent.body);
        assert!(
            sent.body.get("nextCursor").is_some_and(Value::is_null),
            "{path}: {}",
            sent.body
        );
    }
}

#[tokio::test]
async fn worktree_and_terminal_page_sizes_outside_the_range_are_refused() {
    let engine = engine("stored-lists-range");
    for path in PAGED_LISTS {
        for limit in ["0", "201"] {
            let sent = get(&engine, &format!("{path}?limit={limit}")).await;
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
        let foreign = get(&engine, &format!("{path}?cursor=not-a-cursor!")).await;
        assert_eq!(
            foreign.status,
            StatusCode::BAD_REQUEST,
            "{path}: {}",
            foreign.body
        );
    }
}

#[tokio::test]
async fn the_provider_list_data_is_an_array_of_providers() {
    let engine = engine("provider-list");
    let sent = get(&engine, "/api/v1/providers").await;
    assert_eq!(sent.status, StatusCode::OK, "{}", sent.body);
    assert!(sent.body["data"].is_array(), "{}", sent.body);
    assert!(sent.body.get("nextCursor").is_none(), "{}", sent.body);
}

#[tokio::test]
async fn every_listed_agent_says_whether_it_offers_the_improvement_loop() {
    let engine = engine("agent-improvement-offer");
    let sent = get(&engine, "/api/v1/agent-profiles").await;
    assert_eq!(sent.status, StatusCode::OK, "{}", sent.body);
    let agents = sent.body["data"].as_array().cloned().unwrap_or_default();
    assert!(!agents.is_empty(), "{}", sent.body);
    for agent in agents {
        assert_eq!(agent["improvementOffered"], Value::Bool(false), "{agent}");
    }
}
