use axum::body::Body;
use axum::http::{Method, StatusCode};

use super::{Engine, Sent, authorised, engine, send};
use crate::lessons::record::{LessonStatus, pending_sample};

const FIRST: &str = "lsn_00000000000000a1";
const SECOND: &str = "lsn_00000000000000a2";

fn folder(engine: &Engine, name: &str) -> String {
    let directory = engine.root.join(name);
    let _ = std::fs::create_dir_all(&directory);
    directory.to_string_lossy().into_owned()
}

async fn post(engine: &Engine, directory: &str, path: &str) -> Sent {
    let request = authorised(Method::POST, path)
        .header(
            "x-ellmgate-workspace",
            crate::api_v1::workspace_header::encode(directory),
        )
        .body(Body::empty())
        .expect("request");
    send(&engine.router, request).await
}

fn seed(engine: &Engine, directory: &str) {
    let workspace = crate::memory::workspace_key(directory);
    let now = crate::clock::now_ms();
    for id in [FIRST, SECOND] {
        let lesson = pending_sample(id, &workspace, "build", now);
        crate::lessons::store::write(&engine.state.storage, &lesson).expect("seeded");
    }
}

fn status_of(engine: &Engine, directory: &str, id: &str) -> Option<LessonStatus> {
    crate::lessons::store::listed(
        &engine.state.storage,
        &crate::memory::workspace_key(directory),
        None,
        crate::clock::now_ms(),
    )
    .into_iter()
    .find(|lesson| lesson.id == id)
    .map(|lesson| lesson.status)
}

#[tokio::test]
async fn keeping_a_pending_lesson_makes_it_usable_once() {
    let engine = engine("lessons-keep");
    let directory = folder(&engine, "atlas");
    seed(&engine, &directory);
    let path = format!("/api/v1/lessons/{FIRST}/confirmation");
    let kept = post(&engine, &directory, &path).await;
    assert_eq!(kept.status, StatusCode::OK, "{}", kept.body);
    assert_eq!(kept.body["data"]["status"], "kept", "{}", kept.body);
    assert_eq!(kept.body["data"]["kind"], "add_regression_test");
    assert!(kept.body["data"]["keptAt"].is_string(), "{}", kept.body);
    assert_eq!(
        status_of(&engine, &directory, FIRST),
        Some(LessonStatus::Kept)
    );
    let again = post(&engine, &directory, &path).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND, "{}", again.body);
    let dismissed = post(
        &engine,
        &directory,
        &format!("/api/v1/lessons/{FIRST}/dismissal"),
    )
    .await;
    assert_eq!(
        dismissed.status,
        StatusCode::NOT_FOUND,
        "{}",
        dismissed.body
    );
}

#[tokio::test]
async fn discarding_a_pending_lesson_removes_it() {
    let engine = engine("lessons-discard");
    let directory = folder(&engine, "atlas");
    seed(&engine, &directory);
    let path = format!("/api/v1/lessons/{SECOND}/dismissal");
    let sent = post(&engine, &directory, &path).await;
    assert_eq!(sent.status, StatusCode::NO_CONTENT, "{}", sent.body);
    assert_eq!(status_of(&engine, &directory, SECOND), None);
    assert_eq!(
        status_of(&engine, &directory, FIRST),
        Some(LessonStatus::Pending)
    );
    let again = post(&engine, &directory, &path).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND, "{}", again.body);
}

#[tokio::test]
async fn another_workspace_or_a_malformed_id_cannot_keep_or_discard() {
    let engine = engine("lessons-scope");
    let directory = folder(&engine, "atlas");
    let other = folder(&engine, "borealis");
    seed(&engine, &directory);
    for path in [
        format!("/api/v1/lessons/{FIRST}/confirmation"),
        format!("/api/v1/lessons/{SECOND}/dismissal"),
    ] {
        let sent = post(&engine, &other, &path).await;
        assert_eq!(sent.status, StatusCode::NOT_FOUND, "{path}: {}", sent.body);
    }
    for path in [
        "/api/v1/lessons/lsn_1/confirmation",
        "/api/v1/lessons/..%2Fx/dismissal",
    ] {
        let sent = post(&engine, &directory, path).await;
        assert!(sent.status.is_client_error(), "{path}: {}", sent.body);
    }
    assert_eq!(
        status_of(&engine, &directory, FIRST),
        Some(LessonStatus::Pending)
    );
    assert_eq!(
        status_of(&engine, &directory, SECOND),
        Some(LessonStatus::Pending)
    );
}
