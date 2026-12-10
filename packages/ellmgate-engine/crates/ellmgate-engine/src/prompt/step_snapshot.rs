use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::AppState;
use crate::snapshot_queue::{self, Ticket};
use crate::tree_capture::ChangedFiles;

const READ_ONLY_TOOLS: &[&str] = &[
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
];

pub(crate) fn changes_files(name: &str) -> bool {
    !READ_ONLY_TOOLS.contains(&name) && !super::is_interaction_tool(name)
}

pub(crate) trait SnapshotWork: Send + Sync + 'static {
    fn capture(&self) -> Option<String>;
    fn changes_since(&self, tree: &str) -> ChangedFiles;
    fn record(&self, part: &Value);
}

struct LiveWork {
    state: AppState,
    root: PathBuf,
    worktree: String,
    directory: String,
}

impl SnapshotWork for LiveWork {
    fn capture(&self) -> Option<String> {
        crate::tree_capture::capture(&self.root, &self.worktree, &self.directory)
    }

    fn changes_since(&self, tree: &str) -> ChangedFiles {
        crate::tree_capture::changes_since(&self.root, &self.worktree, &self.directory, tree)
    }

    fn record(&self, part: &Value) {
        crate::session::update_part(&self.state, &self.directory, part, None);
    }
}

pub(crate) type StepCapture = Ticket<Option<String>>;
pub(crate) type StepEnd = Ticket<()>;

#[derive(Clone)]
pub(crate) struct StepSnapshots {
    target: Option<(Arc<dyn SnapshotWork>, PathBuf)>,
}

fn with_snapshot(part: &Value, snapshot: &str) -> Value {
    match part {
        Value::Object(map) => {
            let mut map = map.clone();
            map.insert(String::from("snapshot"), json!(snapshot));
            Value::Object(map)
        }
        other => other.clone(),
    }
}

fn patch_part(step_finish: &Value, patch: &ChangedFiles) -> Value {
    json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": step_finish.get("messageId").cloned().unwrap_or(Value::Null),
        "sessionId": step_finish.get("sessionId").cloned().unwrap_or(Value::Null),
        "type": "patch",
        "hash": patch.hash,
        "files": patch.files,
    })
}

impl StepSnapshots {
    pub(crate) async fn open(state: &AppState, worktree: &str, directory: &str) -> Self {
        let Some(root) = crate::tree_capture::root_for(&state.storage) else {
            return Self::disabled();
        };
        let lookup_root = root.clone();
        let lookup_directory = directory.to_string();
        let store = crate::blocking::spawn_blocking(move || {
            crate::tree_capture::store_key(&lookup_root, &lookup_directory)
        })
        .await;
        let Ok(store) = store else {
            tracing::warn!(
                event = "snapshot_store",
                "the snapshot store could not be resolved; this turn takes no snapshots"
            );
            return Self::disabled();
        };
        let work = LiveWork {
            state: state.clone(),
            root,
            worktree: worktree.to_string(),
            directory: directory.to_string(),
        };
        Self::with_work(Arc::new(work), store)
    }

    pub(crate) fn with_work(work: Arc<dyn SnapshotWork>, store: PathBuf) -> Self {
        Self {
            target: Some((work, store)),
        }
    }

    pub(crate) fn disabled() -> Self {
        Self { target: None }
    }

    pub(crate) fn begin(&self, step_start: &Value) -> StepCapture {
        let Some((work, store)) = &self.target else {
            return Ticket::settled_with(None);
        };
        snapshot_queue::note_captured(store);
        let work = Arc::clone(work);
        let step_start = step_start.clone();
        snapshot_queue::enqueue(store.clone(), move || {
            let snapshot = work.capture();
            if let Some(snapshot) = &snapshot {
                work.record(&with_snapshot(&step_start, snapshot));
            }
            snapshot
        })
    }

    pub(crate) fn finish(&self, start: &StepCapture, step_finish: &Value) -> StepEnd {
        let Some((work, store)) = &self.target else {
            return Ticket::settled_with(());
        };
        let work = Arc::clone(work);
        let start = start.clone();
        let step_finish = step_finish.clone();
        snapshot_queue::enqueue(store.clone(), move || {
            if let Some(snapshot) = work.capture() {
                work.record(&with_snapshot(&step_finish, &snapshot));
            }
            let Some(started) = start.settled().flatten() else {
                return;
            };
            let patch = work.changes_since(&started);
            if !patch.files.is_empty() {
                work.record(&patch_part(&step_finish, &patch));
            }
        })
    }

    pub(crate) fn finish_unchanged(&self, start: &StepCapture, step_finish: &Value) -> StepEnd {
        let Some((work, store)) = &self.target else {
            return Ticket::settled_with(());
        };
        let work = Arc::clone(work);
        let start = start.clone();
        let step_finish = step_finish.clone();
        snapshot_queue::enqueue(store.clone(), move || {
            if let Some(started) = start.settled().flatten() {
                work.record(&with_snapshot(&step_finish, &started));
            }
        })
    }

    pub(crate) async fn ready_for_tool(
        &self,
        capture: &StepCapture,
        name: &str,
        token: &CancellationToken,
        session_id: &str,
    ) -> bool {
        if !changes_files(name) {
            return true;
        }
        let Some((_, store)) = &self.target else {
            return true;
        };
        if capture.settled().is_some() && snapshot_queue::idle(store) {
            return true;
        }
        unless_stopped(
            async {
                capture.outcome().await;
                snapshot_queue::settle(store).await;
            },
            token,
            session_id,
        )
        .await
    }
}

async fn unless_stopped(
    work: impl std::future::Future<Output = ()>,
    token: &CancellationToken,
    session_id: &str,
) -> bool {
    tokio::select! {
        biased;
        () = crate::abort::stopped(token, session_id) => false,
        () = work => true,
    }
}

pub(crate) async fn settled_unless_stopped<T: Clone + Default>(
    ticket: &Ticket<T>,
    token: &CancellationToken,
    session_id: &str,
) -> bool {
    if ticket.settled().is_some() {
        return true;
    }
    unless_stopped(
        async {
            ticket.outcome().await;
        },
        token,
        session_id,
    )
    .await
}

#[cfg(test)]
#[path = "step_snapshot_tests.rs"]
mod tests;
