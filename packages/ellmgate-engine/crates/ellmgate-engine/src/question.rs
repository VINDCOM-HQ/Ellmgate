use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};
use tokio::sync::oneshot;

pub enum Outcome {
    Answers(Value),
    Rejected,
}

struct Pending {
    sender: oneshot::Sender<Outcome>,
    directory: String,
    session_id: String,
    info: Value,
}

static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

pub async fn ask(
    directory: &str,
    session_id: &str,
    questions: Value,
    tool: Option<Value>,
) -> Outcome {
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Question);
    let (sender, receiver) = oneshot::channel();
    let mut info = json!({
        "id": id,
        "sessionId": session_id,
        "questions": questions,
    });
    if let Some(tool) = tool
        && let Value::Object(map) = &mut info
    {
        map.insert(String::from("tool"), tool);
    }
    let info = crate::delegation::labelled(session_id, info);
    let info = crate::harness_triggers::label::labelled(info);
    if let Ok(mut guard) = pending().lock() {
        guard.insert(
            id.clone(),
            Pending {
                sender,
                directory: directory.to_string(),
                session_id: session_id.to_string(),
                info: info.clone(),
            },
        );
    }
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::QuestionRequested,
        info,
    );
    crate::delegation::slots::while_waiting(session_id, receiver)
        .await
        .unwrap_or(Outcome::Rejected)
}

pub fn list() -> Vec<Value> {
    pending()
        .lock()
        .map(|guard| guard.values().map(|entry| entry.info.clone()).collect())
        .unwrap_or_default()
}

pub fn reply_registry(request_id: &str, answers: Value) -> bool {
    let entry = pending()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(request_id));
    let answered = entry.is_some();
    if let Some(entry) = entry {
        crate::event_hub::publish(
            &entry.directory,
            crate::event_kind::EventKind::QuestionAnswered,
            json!({ "sessionId": entry.session_id, "requestId": request_id, "answers": answers }),
        );
        let _ = entry.sender.send(Outcome::Answers(answers));
    }
    answered
}

pub fn reject_registry(request_id: &str) -> bool {
    let entry = pending()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(request_id));
    let dismissed = entry.is_some();
    if let Some(entry) = entry {
        crate::event_hub::publish(
            &entry.directory,
            crate::event_kind::EventKind::QuestionDismissed,
            json!({ "sessionId": entry.session_id, "requestId": request_id }),
        );
        let _ = entry.sender.send(Outcome::Rejected);
    }
    dismissed
}

#[cfg(test)]
#[path = "question_tests.rs"]
mod tests;
