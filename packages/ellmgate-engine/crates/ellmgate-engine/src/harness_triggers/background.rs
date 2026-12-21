use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, OnceLock, PoisonError};

use serde_json::Value;
use tokio::sync::broadcast::error::RecvError;

use super::events::FinishedChild;
use crate::event_kind::EventKind;

const CHILDREN_KEPT: usize = 16;
const PARENTS_KEPT: usize = 256;

struct Queued {
    children: Vec<FinishedChild>,
    born: u64,
}

struct Finished {
    parents: HashMap<String, Queued>,
    counter: u64,
}

static FINISHED: LazyLock<Mutex<Finished>> = LazyLock::new(|| {
    Mutex::new(Finished {
        parents: HashMap::new(),
        counter: 0,
    })
});

static LISTENING: OnceLock<()> = OnceLock::new();

pub(crate) fn listen() {
    LISTENING.get_or_init(|| {
        let receiver = crate::event_hub::subscribe();
        let started = std::thread::Builder::new()
            .name(String::from("harness-background-children"))
            .spawn(move || watch(receiver));
        if started.is_err() {
            tracing::warn!(
                event = "harness.background_listener",
                "background sub-agent results could not be watched for harness triggers"
            );
        }
    });
}

fn watch(mut receiver: tokio::sync::broadcast::Receiver<crate::event_hub::Notice>) {
    loop {
        match receiver.blocking_recv() {
            Ok(notice) => note(notice.kind, &notice.payload),
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return,
        }
    }
}

fn note(kind: Option<EventKind>, payload: &Value) {
    let failed = match kind {
        Some(EventKind::BackgroundTaskFinished) => false,
        Some(EventKind::BackgroundTaskFailed) => true,
        _ => return,
    };
    let properties = &payload["properties"];
    let (Some(parent), Some(child)) = (
        properties.get("parentId").and_then(Value::as_str),
        properties.get("sessionId").and_then(Value::as_str),
    ) else {
        return;
    };
    queue(
        parent,
        FinishedChild {
            session_id: child.to_string(),
            failed,
        },
    );
}

fn evict_oldest(parents: &mut HashMap<String, Queued>) {
    let oldest = parents
        .iter()
        .min_by_key(|(_, queued)| queued.born)
        .map(|(parent, _)| parent.clone());
    if let Some(oldest) = oldest {
        parents.remove(&oldest);
    }
}

pub(crate) fn queue(parent: &str, child: FinishedChild) {
    let mut finished = FINISHED.lock().unwrap_or_else(PoisonError::into_inner);
    let finished = &mut *finished;
    if !finished.parents.contains_key(parent) && finished.parents.len() >= PARENTS_KEPT {
        evict_oldest(&mut finished.parents);
    }
    finished.counter += 1;
    let born = finished.counter;
    let queued = finished
        .parents
        .entry(parent.to_string())
        .or_insert_with(|| Queued {
            children: Vec::new(),
            born,
        });
    if queued.children.len() < CHILDREN_KEPT {
        queued.children.push(child);
    }
}

pub(crate) fn take(parent: &str) -> Vec<FinishedChild> {
    FINISHED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .parents
        .remove(parent)
        .map(|queued| queued.children)
        .unwrap_or_default()
}
