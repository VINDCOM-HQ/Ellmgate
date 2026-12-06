use ellmgate_engine_store::{LEASE_TTL_MS, LeaseHolder, LeaseState, now_ms};
use serde_json::json;

use super::*;

fn storage(label: &str) -> (Storage, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-turn-lease-{label}-{}",
        crate::id_mint::scratch_token()
    ));
    (Storage::at(root.clone()), root)
}

fn session_id(label: &str) -> String {
    format!("sn_lease_{label}_{}", crate::id_mint::scratch_token())
}

fn seeded(label: &str) -> (Storage, std::path::PathBuf, String) {
    let (storage, root) = storage(label);
    let id = session_id(label);
    crate::store::test_support::seed_session(&storage, "", &json!({ "id": id }));
    (storage, root, id)
}

fn workspace() -> String {
    crate::store::workspace_of("")
}

#[test]
fn a_turn_lease_is_reentrant_in_one_process_and_released_by_the_last_guard() {
    let (storage, root, id) = seeded("reentrant");
    let repository = storage.repository().unwrap();
    let first = begin(&storage, &workspace(), &id).unwrap();
    let second = begin(&storage, &workspace(), &id).unwrap();
    assert!(held_here(&id));
    assert!(repository.turn_lease_is_live(&id).unwrap());
    drop(first);
    assert!(repository.turn_lease_is_live(&id).unwrap());
    drop(second);
    assert!(!held_here(&id));
    assert!(!repository.turn_lease_is_live(&id).unwrap());
    drop(repository);
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_session_held_by_another_process_is_busy_and_can_be_asked_to_cancel() {
    let (storage, root, id) = seeded("busy");
    let foreign = LeaseHolder::generate().unwrap();
    let database = root.join("local");
    let conn = rusqlite::Connection::open(database.join("ellmgate.db")).unwrap();
    conn.execute(
        "INSERT INTO session_lease (session_id, holder, expires_ms, cancel_requested) VALUES (?1, ?2, ?3, 0)",
        rusqlite::params![id, foreign.as_str(), now_ms() + LEASE_TTL_MS],
    )
    .unwrap();
    let error = begin(&storage, &workspace(), &id).err().unwrap();
    assert_eq!(error.code(), "session_busy");
    assert_eq!(error.status(), axum::http::StatusCode::CONFLICT);
    assert!(request_cancel(&storage, &workspace(), &id));
    let flag: i64 = conn
        .query_row(
            "SELECT cancel_requested FROM session_lease WHERE session_id = ?1",
            rusqlite::params![id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(flag, 1);
    drop(conn);
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn an_expired_foreign_lease_is_taken_over() {
    let (storage, root, id) = seeded("takeover");
    let foreign = LeaseHolder::generate().unwrap();
    let conn = rusqlite::Connection::open(root.join("local").join("ellmgate.db")).unwrap();
    conn.execute(
        "INSERT INTO session_lease (session_id, holder, expires_ms, cancel_requested) VALUES (?1, ?2, ?3, 0)",
        rusqlite::params![id, foreign.as_str(), now_ms() - 1],
    )
    .unwrap();
    drop(conn);
    let guard = begin(&storage, &workspace(), &id).unwrap();
    assert!(
        storage
            .repository()
            .unwrap()
            .turn_lease_is_live(&id)
            .unwrap()
    );
    drop(guard);
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn a_cancel_requested_through_the_lease_aborts_the_local_turn() {
    let (storage, root, id) = seeded("cancel");
    let token = crate::abort::register(&id);
    let guard = begin(&storage, &workspace(), &id).unwrap();
    let conn = rusqlite::Connection::open(root.join("local").join("ellmgate.db")).unwrap();
    conn.execute(
        "UPDATE session_lease SET cancel_requested = 1 WHERE session_id = ?1",
        rusqlite::params![id],
    )
    .unwrap();
    drop(conn);
    let repository = storage.repository().unwrap();
    assert_eq!(
        repository.renew_turn(&id).unwrap(),
        LeaseState::Held {
            cancel_requested: true
        }
    );
    renew_once(&repository, &id).await;
    assert!(token.is_cancelled());
    crate::abort::clear(&id);
    drop(guard);
    drop(repository);
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_turn_on_a_missing_session_is_refused() {
    let (storage, root) = storage("missing");
    let error = begin(&storage, &workspace(), &session_id("missing"))
        .err()
        .unwrap();
    assert_eq!(error.code(), "not_found");
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}
