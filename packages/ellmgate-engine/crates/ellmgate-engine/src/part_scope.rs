use serde_json::Value;

use crate::storage::Storage;

#[derive(Clone, Copy, Debug)]
pub(crate) struct PartRef<'a> {
    pub session_id: &'a str,
    pub message_id: &'a str,
    pub part_id: &'a str,
}

fn ids_match(target: PartRef<'_>, value: &Value) -> bool {
    value.get("id").and_then(Value::as_str) == Some(target.part_id)
        && value.get("messageId").and_then(Value::as_str) == Some(target.message_id)
        && value.get("sessionId").and_then(Value::as_str) == Some(target.session_id)
}

pub(crate) fn part_belongs_to(
    storage: &Storage,
    directory: &str,
    target: PartRef<'_>,
    body: &Value,
) -> bool {
    if !ids_match(target, body) {
        return false;
    }
    stored_part_belongs_to(storage, directory, target)
}

pub(crate) fn stored_part_belongs_to(
    storage: &Storage,
    directory: &str,
    target: PartRef<'_>,
) -> bool {
    let Ok(repository) = storage.repository() else {
        return false;
    };
    let workspace = crate::store::workspace_of(directory);
    let message_in_session = matches!(
        repository.message(&workspace, target.session_id, target.message_id),
        Ok(Some(_))
    );
    let stored_matches = matches!(
        repository.part(&workspace, target.part_id),
        Ok(Some(stored)) if ids_match(target, &stored)
    );
    message_in_session && stored_matches
}

#[cfg(test)]
#[path = "part_scope_tests.rs"]
mod tests;
