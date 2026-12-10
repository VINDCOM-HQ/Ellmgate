use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue};
use ellmgate_safe_remove::ScratchDir;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::id_mint::{EidKind, mint_string};

const TREE: &str = "0123456789abcdef0123456789abcdef01234567";
const WATCHDOG: Duration = Duration::from_secs(10);
const PROMPT: Duration = Duration::from_secs(2);
const READING_TOOLS: [&str; 18] = [
    "read",
    "glob",
    "grep",
    "list",
    "websearch",
    "webfetch",
    "todowrite",
    "session_search",
    "invalid",
    "recall",
    "remember",
    "question",
    "plan_enter",
    "plan_exit",
    "spec_enter",
    "spec_exit",
    "harness_enter",
    "harness_exit",
];

struct Gate {
    open: Mutex<bool>,
    changed: Condvar,
}

impl Gate {
    fn closed() -> Arc<Self> {
        let gate = Arc::new(Self {
            open: Mutex::new(false),
            changed: Condvar::new(),
        });
        let watchdog = Arc::clone(&gate);
        std::thread::spawn(move || {
            std::thread::sleep(WATCHDOG);
            watchdog.open();
        });
        gate
    }

    fn opened() -> Arc<Self> {
        let gate = Self::closed();
        gate.open();
        gate
    }

    fn open(&self) {
        *self.open.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.changed.notify_all();
    }

    fn pass(&self) {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        while !*open {
            open = self
                .changed
                .wait(open)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

struct FakeWork {
    gate: Arc<Gate>,
    snapshot: Option<String>,
    changed: Vec<String>,
    log: Mutex<Vec<String>>,
    parts: Mutex<Vec<Value>>,
}

impl FakeWork {
    fn new(gate: &Arc<Gate>, snapshot: Option<&str>, changed: &[&str]) -> Arc<Self> {
        Arc::new(Self {
            gate: Arc::clone(gate),
            snapshot: snapshot.map(str::to_string),
            changed: changed.iter().map(|file| (*file).to_string()).collect(),
            log: Mutex::new(Vec::new()),
            parts: Mutex::new(Vec::new()),
        })
    }

    fn note(&self, event: &str) {
        self.log
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(event.to_string());
    }

    fn log(&self) -> Vec<String> {
        self.log
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn parts(&self) -> Vec<Value> {
        self.parts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl SnapshotWork for FakeWork {
    fn capture(&self) -> Option<String> {
        self.gate.pass();
        self.note("captured");
        self.snapshot.clone()
    }

    fn changes_since(&self, tree: &str) -> ChangedFiles {
        ChangedFiles {
            hash: tree.to_string(),
            files: self.changed.clone(),
        }
    }

    fn record(&self, part: &Value) {
        self.parts
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(part.clone());
    }
}

fn store() -> PathBuf {
    PathBuf::from(format!(
        "step-snapshot-store-{}",
        crate::id_mint::scratch_token()
    ))
}

fn session() -> String {
    mint_string(EidKind::Session)
}

fn step_part(kind: &str, message_id: &str, session_id: &str) -> Value {
    json!({
        "id": mint_string(EidKind::Block),
        "messageId": message_id,
        "sessionId": session_id,
        "type": kind,
    })
}

fn snapshots_for(work: &Arc<FakeWork>) -> StepSnapshots {
    let work: Arc<dyn SnapshotWork> = Arc::clone(work) as Arc<dyn SnapshotWork>;
    StepSnapshots::with_work(work, store())
}

#[tokio::test]
async fn the_model_request_is_sent_while_a_slow_capture_is_still_running() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &[]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let step_start = step_part("step-start", "mg_request", &session_id);

    let started = Instant::now();
    let capture = snapshots.begin(&step_start);
    work.note("model request sent");
    let waited = started.elapsed();

    assert!(waited < PROMPT, "starting the step waited {waited:?}");
    assert_eq!(capture.settled(), None);
    assert_eq!(work.log(), vec!["model request sent"]);
    assert!(work.parts().is_empty());

    gate.open();
    assert_eq!(capture.outcome().await, Some(TREE.to_string()));
    assert_eq!(work.log(), vec!["model request sent", "captured"]);
    let recorded = work.parts();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0]["id"], step_start["id"]);
    assert_eq!(recorded[0]["type"], "step-start");
    assert_eq!(recorded[0]["snapshot"], TREE);
}

#[tokio::test]
async fn a_file_changing_tool_waits_for_the_step_capture() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &[]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let capture = snapshots.begin(&step_part("step-start", "mg_edit", &session_id));
    let token = CancellationToken::new();

    let edit = {
        let capture = capture.clone();
        let token = token.clone();
        let work = Arc::clone(&work);
        let snapshots = snapshots.clone();
        let session_id = session_id.clone();
        tokio::spawn(async move {
            let ready = snapshots
                .ready_for_tool(&capture, "edit", &token, &session_id)
                .await;
            work.note("edit ran");
            ready
        })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!edit.is_finished(), "the edit ran before the capture");
    assert!(work.log().is_empty());

    gate.open();
    let ready = tokio::time::timeout(WATCHDOG, edit)
        .await
        .expect("the edit went ahead once the capture finished")
        .expect("the edit task");
    assert!(ready);
    assert_eq!(work.log(), vec!["captured", "edit ran"]);
}

#[tokio::test]
async fn a_read_only_tool_does_not_wait_for_the_step_capture() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &[]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let capture = snapshots.begin(&step_part("step-start", "mg_read", &session_id));
    let token = CancellationToken::new();

    for name in READING_TOOLS {
        let ready = tokio::time::timeout(
            PROMPT,
            snapshots.ready_for_tool(&capture, name, &token, &session_id),
        )
        .await
        .unwrap_or_else(|_| panic!("{name} waited for the capture"));
        assert!(ready, "{name}");
    }
    assert_eq!(capture.settled(), None);
    gate.open();
    assert_eq!(capture.outcome().await, Some(TREE.to_string()));
}

#[test]
fn every_tool_that_can_change_files_waits_and_reading_tools_do_not() {
    for name in [
        "write",
        "edit",
        "apply_patch",
        "office_write",
        "bash",
        "task",
        "teammate",
        "github_create_file",
        "plugin_publish",
    ] {
        assert!(changes_files(name), "{name} must wait for the step capture");
    }
    for name in READING_TOOLS {
        assert!(!changes_files(name), "{name} only reads");
    }
}

#[tokio::test]
async fn stop_during_a_pending_capture_does_not_wait_for_it() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &[]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let step_start = step_part("step-start", "mg_stop", &session_id);
    let capture = snapshots.begin(&step_start);
    let token = CancellationToken::new();

    let write = {
        let capture = capture.clone();
        let token = token.clone();
        let snapshots = snapshots.clone();
        let session_id = session_id.clone();
        tokio::spawn(async move {
            snapshots
                .ready_for_tool(&capture, "write", &token, &session_id)
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let stopped_at = Instant::now();
    token.cancel();
    let ready = tokio::time::timeout(PROMPT, write)
        .await
        .expect("stop was not held up by the capture")
        .expect("the write task");
    assert!(!ready, "a stopped turn must not run the write");
    assert!(stopped_at.elapsed() < PROMPT);
    assert_eq!(capture.settled(), None);

    let step_end = snapshots.finish(&capture, &step_part("step-finish", "mg_stop", &session_id));
    assert!(
        !tokio::time::timeout(
            PROMPT,
            settled_unless_stopped(&step_end, &token, &session_id)
        )
        .await
        .expect("stop was not held up by the step end")
    );

    gate.open();
    assert_eq!(capture.outcome().await, Some(TREE.to_string()));
    step_end.outcome().await;
    assert_eq!(work.parts()[0]["id"], step_start["id"]);
    assert_eq!(work.parts()[0]["snapshot"], TREE);
}

#[tokio::test]
async fn a_failed_capture_behaves_as_before() {
    let gate = Gate::opened();
    let work = FakeWork::new(&gate, None, &["/work/a.txt"]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let token = CancellationToken::new();
    let capture = snapshots.begin(&step_part("step-start", "mg_fail", &session_id));

    assert_eq!(capture.outcome().await, None);
    assert!(
        snapshots
            .ready_for_tool(&capture, "edit", &token, &session_id)
            .await
    );
    let step_end = snapshots.finish(&capture, &step_part("step-finish", "mg_fail", &session_id));
    step_end.outcome().await;

    assert!(
        work.parts().is_empty(),
        "no snapshot and no patch are recorded when the capture fails: {:?}",
        work.parts()
    );
}

#[tokio::test]
async fn the_step_end_records_the_finish_snapshot_and_the_patch_after_the_start_capture() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &["/work/a.txt"]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let step_start = step_part("step-start", "mg_patch", &session_id);
    let step_finish = step_part("step-finish", "mg_patch", &session_id);
    let capture = snapshots.begin(&step_start);
    let step_end = snapshots.finish(&capture, &step_finish);

    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(step_end.settled(), None);
    assert!(work.parts().is_empty());

    gate.open();
    step_end.outcome().await;
    assert_eq!(capture.settled(), Some(Some(TREE.to_string())));
    let recorded = work.parts();
    let kinds: Vec<&str> = recorded
        .iter()
        .filter_map(|part| part["type"].as_str())
        .collect();
    assert_eq!(kinds, vec!["step-start", "step-finish", "patch"]);
    assert_eq!(recorded[1]["id"], step_finish["id"]);
    assert_eq!(recorded[1]["snapshot"], TREE);
    assert_eq!(recorded[2]["hash"], TREE);
    assert_eq!(recorded[2]["files"], json!(["/work/a.txt"]));
    assert_eq!(recorded[2]["messageId"], "mg_patch");
    assert_eq!(recorded[2]["sessionId"], json!(session_id));
}

fn scratch(label: &str) -> ScratchDir {
    ScratchDir::new(&format!("ellmgate-step-snapshot-{label}"))
        .unwrap_or_else(|error| panic!("{error}"))
}

fn workspace_headers(directory: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-ellmgate-workspace",
        HeaderValue::from_str(&crate::api_v1::workspace_header::encode(directory))
            .unwrap_or_else(|error| panic!("{error}")),
    );
    headers
}

#[tokio::test]
async fn revert_restores_the_state_before_a_step_whose_capture_ran_in_the_background() {
    let project = scratch("project");
    let data = scratch("data");
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .replace('\\', "/");
    let file = project.path().join("notes.txt");
    let created = project.path().join("created.txt");
    std::fs::write(&file, "before the step").unwrap_or_else(|error| panic!("{error}"));

    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(data.path().join("storage")),
    };
    let session_id = session();
    let user_id = mint_string(EidKind::Message);
    let assistant_id = mint_string(EidKind::Message);
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({ "id": user_id, "role": "user", "sessionId": session_id, "time": { "created": 1 } }),
    );
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({ "id": assistant_id, "role": "assistant", "sessionId": session_id, "time": { "created": 2 } }),
    );

    let snapshots = StepSnapshots::open(&state, &directory, &directory).await;
    let step_start = step_part("step-start", &assistant_id, &session_id);
    crate::session::update_part(&state, &directory, &step_start, None);
    let capture = snapshots.begin(&step_start);
    let token = CancellationToken::new();
    assert!(
        snapshots
            .ready_for_tool(&capture, "write", &token, &session_id)
            .await
    );
    std::fs::write(&file, "changed by the step").unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(&created, "new").unwrap_or_else(|error| panic!("{error}"));

    let step_finish = step_part("step-finish", &assistant_id, &session_id);
    crate::session::update_part(&state, &directory, &step_finish, None);
    let _background = snapshots.finish(&capture, &step_finish);

    let response = crate::session::session_revert(
        State(state.clone()),
        Path(session_id.clone()),
        workspace_headers(&directory),
        axum::body::Bytes::from(json!({ "messageId": assistant_id }).to_string()),
    )
    .await;
    assert_eq!(response.status(), axum::http::StatusCode::OK);

    assert_eq!(
        std::fs::read_to_string(&file).unwrap_or_default(),
        "before the step"
    );
    assert!(!created.exists(), "a file the step created is removed");
    let parts = crate::session::message_parts(&state, &directory, &assistant_id);
    let snapshot_of = |kind: &str| {
        parts
            .iter()
            .find(|part| part["type"] == kind)
            .and_then(|part| part["snapshot"].as_str())
            .map(str::to_string)
    };
    assert!(snapshot_of("step-start").is_some(), "{parts:?}");
    assert!(snapshot_of("step-finish").is_some(), "{parts:?}");
    assert!(
        parts.iter().any(|part| part["type"] == "patch"),
        "{parts:?}"
    );
}

#[tokio::test]
async fn a_file_changing_tool_also_waits_for_snapshot_work_queued_before_it() {
    let gate = Gate::opened();
    let work = FakeWork::new(&gate, Some(TREE), &[]);
    let store = store();
    let snapshots =
        StepSnapshots::with_work(Arc::clone(&work) as Arc<dyn SnapshotWork>, store.clone());
    let session_id = session();
    let capture = snapshots.begin(&step_part("step-start", "mg_queue", &session_id));
    assert_eq!(capture.outcome().await, Some(TREE.to_string()));

    let (release, held) = std::sync::mpsc::channel::<()>();
    let earlier = crate::snapshot_queue::enqueue(store, move || {
        let _ = held.recv_timeout(WATCHDOG);
    });
    let token = CancellationToken::new();
    let write = {
        let snapshots = snapshots.clone();
        let capture = capture.clone();
        let token = token.clone();
        let session_id = session_id.clone();
        tokio::spawn(async move {
            snapshots
                .ready_for_tool(&capture, "write", &token, &session_id)
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(
        !write.is_finished(),
        "the write ran while another capture of the store was queued"
    );
    release.send(()).unwrap_or_else(|error| panic!("{error}"));
    assert!(
        tokio::time::timeout(WATCHDOG, write)
            .await
            .expect("the write went ahead once the queue drained")
            .expect("the write task")
    );
    assert_eq!(earlier.settled(), Some(()));
}

#[tokio::test]
async fn a_last_step_without_file_changes_reuses_the_start_snapshot_and_writes_no_patch() {
    let gate = Gate::closed();
    let work = FakeWork::new(&gate, Some(TREE), &["/work/edited-by-someone-else.txt"]);
    let snapshots = snapshots_for(&work);
    let session_id = session();
    let step_finish = step_part("step-finish", "mg_quiet", &session_id);
    let capture = snapshots.begin(&step_part("step-start", "mg_quiet", &session_id));
    let step_end = snapshots.finish_unchanged(&capture, &step_finish);
    assert_eq!(step_end.settled(), None);

    gate.open();
    step_end.outcome().await;
    assert_eq!(work.log(), vec!["captured"], "only the start capture ran");
    let recorded = work.parts();
    let kinds: Vec<&str> = recorded
        .iter()
        .filter_map(|part| part["type"].as_str())
        .collect();
    assert_eq!(kinds, vec!["step-start", "step-finish"]);
    assert_eq!(recorded[1]["id"], step_finish["id"]);
    assert_eq!(recorded[1]["snapshot"], TREE);
}
