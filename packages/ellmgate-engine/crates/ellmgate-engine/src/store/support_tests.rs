use std::sync::Arc;

use ellmgate_engine_store::SessionOrigin;
use serde_json::{Value, json};

use super::{Repository, workspace_of};
use crate::storage::Storage;

pub(crate) fn repo(storage: &Storage) -> Arc<dyn Repository> {
    storage
        .repository()
        .unwrap_or_else(|error| panic!("the test store is unavailable: {error}"))
}

fn text<'a>(record: &'a Value, field: &str) -> &'a str {
    record
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

pub(crate) fn seed_session(storage: &Storage, directory: &str, record: &Value) {
    let workspace = workspace_of(directory);
    let repository = repo(storage);
    let id = text(record, "id");
    if let Ok(Some(current)) = repository.session(&workspace, id) {
        repository
            .replace_session(&workspace, id, current.rv, record)
            .unwrap_or_else(|error| panic!("could not replace the test session: {error}"));
        return;
    }
    repository
        .create_session(&workspace, record, SessionOrigin::Local)
        .unwrap_or_else(|error| panic!("could not seed the test session: {error}"));
}

pub(crate) fn ensure_session(storage: &Storage, directory: &str, session_id: &str) {
    let workspace = workspace_of(directory);
    if matches!(repo(storage).session(&workspace, session_id), Ok(Some(_))) {
        return;
    }
    seed_session(
        storage,
        directory,
        &json!({ "id": session_id, "directory": directory, "time": { "created": 1, "updated": 1 } }),
    );
}

pub(crate) fn seed_message(storage: &Storage, directory: &str, info: &Value) {
    ensure_session(storage, directory, text(info, "sessionId"));
    repo(storage)
        .put_message(&workspace_of(directory), info)
        .unwrap_or_else(|error| panic!("could not seed the test message: {error}"));
}

pub(crate) fn seed_part(storage: &Storage, directory: &str, part: &Value) {
    let workspace = workspace_of(directory);
    let session_id = text(part, "sessionId");
    let message_id = text(part, "messageId");
    if !matches!(
        repo(storage).message(&workspace, session_id, message_id),
        Ok(Some(_))
    ) {
        seed_message(
            storage,
            directory,
            &json!({ "id": message_id, "sessionId": session_id, "role": "user", "time": { "created": 1 } }),
        );
    }
    repo(storage)
        .put_part(&workspace, part)
        .unwrap_or_else(|error| panic!("could not seed the test part: {error}"));
}

pub(crate) fn session(storage: &Storage, directory: &str, id: &str) -> Option<Value> {
    repo(storage)
        .session(&workspace_of(directory), id)
        .ok()
        .flatten()
        .map(|versioned| versioned.record)
}

pub(crate) fn part(storage: &Storage, directory: &str, id: &str) -> Option<Value> {
    repo(storage)
        .part(&workspace_of(directory), id)
        .ok()
        .flatten()
}

pub(crate) fn put_project(storage: &Storage, record: &Value) {
    let id = text(record, "id").to_owned();
    repo(storage)
        .modify_project(&id, &mut |_| Some(record.clone()))
        .unwrap_or_else(|error| panic!("could not seed the test project: {error}"));
}

pub(crate) fn project(storage: &Storage, id: &str) -> Option<Value> {
    repo(storage).project(id).ok().flatten()
}
