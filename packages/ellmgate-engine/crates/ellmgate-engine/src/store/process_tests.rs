use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

use serde_json::{Value, json};

use crate::AppState;
use crate::storage::Storage;
use crate::store::test_support;

const ROLE: &str = "ELLMGATE_ENGINE_PROCESS_TEST_ROLE";
const ROOT: &str = "ELLMGATE_ENGINE_PROCESS_TEST_ROOT";
const SESSION: &str = "ELLMGATE_ENGINE_PROCESS_TEST_SESSION";
const COUNT: &str = "ELLMGATE_ENGINE_PROCESS_TEST_COUNT";
const DIRECTORY: &str = "";

struct Root(PathBuf);

impl Root {
    fn new(label: &str) -> Self {
        Self(std::env::temp_dir().join(format!(
            "ellmgate-engine-processes-{label}-{}",
            crate::id_mint::scratch_token()
        )))
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn state_at(root: &Path) -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage: Storage::at(root.to_path_buf()),
    }
}

fn spawn(role: &str, root: &Path, session: &str, count: usize) -> Child {
    Command::new(ellmgate_process_self::image_path().unwrap())
        .args([
            "--exact",
            "store::process_tests::child_engine",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(ROLE, role)
        .env(ROOT, root)
        .env(SESSION, session)
        .env(COUNT, count.to_string())
        .spawn()
        .unwrap()
}

fn wait(child: Child) {
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "child engine failed: {:?}",
        output.status
    );
}

fn workspace() -> String {
    crate::store::workspace_of(DIRECTORY)
}

fn append_messages(state: &AppState, session: &str, count: usize) {
    for index in 0..count {
        crate::session::update_message(
            state,
            DIRECTORY,
            &json!({
                "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Message),
                "sessionId": session,
                "role": if index % 2 == 0 { "user" } else { "assistant" },
                "time": { "created": crate::clock::now_ms() },
            }),
        );
    }
}

#[tokio::test]
async fn child_engine() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let root = PathBuf::from(std::env::var(ROOT).unwrap());
    let session = std::env::var(SESSION).unwrap();
    let count: usize = std::env::var(COUNT).unwrap().parse().unwrap();
    let state = state_at(&root);
    match role.as_str() {
        "append" => append_messages(&state, &session, count),
        "busy" => {
            let error = crate::store::turn_lease::begin(&state.storage, &workspace(), &session)
                .err()
                .unwrap();
            assert_eq!(error.code(), "session_busy");
            assert!(crate::store::turn_lease::request_cancel(
                &state.storage,
                &workspace(),
                &session
            ));
        }
        "crash_holding" => {
            let guard =
                crate::store::turn_lease::begin(&state.storage, &workspace(), &session).unwrap();
            std::mem::forget(guard);
            std::process::exit(0);
        }
        "retention" => {
            crate::retention::apply_with_days(&state, 1).unwrap();
        }
        "sweep" => {
            let cleared = crate::session::clear_stale_compacting_markers(&state.storage).unwrap();
            assert_eq!(cleared, count);
        }
        other => panic!("unknown role {other}"),
    }
    assert!(state.storage.ensure_access().is_ok());
}

fn seed(state: &AppState, id: &str, record: Value) {
    let mut record = record;
    record["id"] = json!(id);
    test_support::seed_session(&state.storage, DIRECTORY, &record);
}

fn orders(state: &AppState, session: &str) -> Vec<i64> {
    crate::session::assemble_messages(state, DIRECTORY, session)
        .iter()
        .map(|entry| entry["info"]["order"].as_i64().unwrap_or_default())
        .collect()
}

fn assert_contiguous(state: &AppState, session: &str, expected: usize) {
    let seen = orders(state, session);
    let unique: HashSet<i64> = seen.iter().copied().collect();
    assert_eq!(seen.len(), expected);
    assert_eq!(unique.len(), expected);
    assert_eq!(
        seen,
        (1..=i64::try_from(expected).unwrap()).collect::<Vec<_>>()
    );
}

#[test]
fn two_and_three_engine_processes_writing_one_session_get_unique_contiguous_order() {
    let root = Root::new("writes");
    let state = state_at(&root.0);
    let session = "sn_processes_write";
    seed(
        &state,
        session,
        json!({ "time": { "created": 1, "updated": 1 } }),
    );
    let children: Vec<Child> = (0..2)
        .map(|_| spawn("append", &root.0, session, 40))
        .collect();
    children.into_iter().for_each(wait);
    assert_contiguous(&state, session, 80);
    let children: Vec<Child> = (0..3)
        .map(|_| spawn("append", &root.0, session, 30))
        .collect();
    append_messages(&state, session, 20);
    children.into_iter().for_each(wait);
    assert_contiguous(&state, session, 190);
    assert!(state.storage.ensure_access().is_ok());
}

#[tokio::test]
async fn a_second_engine_process_gets_session_busy_and_can_cancel_the_running_turn() {
    let root = Root::new("busy");
    let state = state_at(&root.0);
    let session = "sn_processes_busy";
    seed(
        &state,
        session,
        json!({ "time": { "created": 1, "updated": 1 } }),
    );
    let token = crate::abort::register(session);
    let guard = crate::store::turn_lease::begin(&state.storage, &workspace(), session).unwrap();
    wait(spawn("busy", &root.0, session, 0));
    let repository = test_support::repo(&state.storage);
    crate::store::turn_lease::renew_once(&repository, session).await;
    assert!(token.is_cancelled());
    crate::abort::clear(session);
    drop(guard);
    assert!(!repository.turn_lease_is_live(session).unwrap());
}

#[test]
fn a_lease_left_by_a_crashed_engine_blocks_until_it_expires_then_is_taken_over() {
    let root = Root::new("crash");
    let state = state_at(&root.0);
    let session = "sn_processes_crash";
    seed(
        &state,
        session,
        json!({ "time": { "created": 1, "updated": 1 } }),
    );
    wait(spawn("crash_holding", &root.0, session, 0));
    let busy = crate::store::turn_lease::begin(&state.storage, &workspace(), session)
        .err()
        .unwrap();
    assert_eq!(busy.code(), "session_busy");
    let conn = rusqlite::Connection::open(root.0.join("local").join("ellmgate.db")).unwrap();
    conn.execute("UPDATE session_lease SET expires_ms = 0", [])
        .unwrap();
    drop(conn);
    let guard = crate::store::turn_lease::begin(&state.storage, &workspace(), session).unwrap();
    drop(guard);
}

#[test]
fn retention_in_another_engine_process_keeps_sessions_with_a_live_turn() {
    let root = Root::new("retention");
    let state = state_at(&root.0);
    let old = json!({ "time": { "created": 1, "updated": 1 } });
    seed(&state, "sn_processes_leased", old.clone());
    seed(&state, "sn_processes_idle", old);
    seed(
        &state,
        "sn_processes_recent",
        json!({ "time": { "created": 1, "updated": crate::clock::now_ms() } }),
    );
    let guard =
        crate::store::turn_lease::begin(&state.storage, &workspace(), "sn_processes_leased")
            .unwrap();
    wait(spawn("retention", &root.0, "", 0));
    assert!(test_support::session(&state.storage, DIRECTORY, "sn_processes_leased").is_some());
    assert!(test_support::session(&state.storage, DIRECTORY, "sn_processes_recent").is_some());
    assert!(test_support::session(&state.storage, DIRECTORY, "sn_processes_idle").is_none());
    drop(guard);
}

#[test]
fn the_compacting_sweep_in_another_engine_process_leaves_a_running_turn_alone() {
    let root = Root::new("sweep");
    let state = state_at(&root.0);
    let marked = json!({ "time": { "created": 1, "updated": 2, "compacting": 3 } });
    seed(&state, "sn_processes_compacting_live", marked.clone());
    seed(&state, "sn_processes_compacting_stale", marked);
    let guard = crate::store::turn_lease::begin(
        &state.storage,
        &workspace(),
        "sn_processes_compacting_live",
    )
    .unwrap();
    wait(spawn("sweep", &root.0, "", 1));
    let live =
        test_support::session(&state.storage, DIRECTORY, "sn_processes_compacting_live").unwrap();
    let stale =
        test_support::session(&state.storage, DIRECTORY, "sn_processes_compacting_stale").unwrap();
    assert_eq!(live["time"]["compacting"], 3);
    assert!(stale["time"].get("compacting").is_none());
    drop(guard);
}
