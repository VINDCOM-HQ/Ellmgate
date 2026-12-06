use std::collections::BTreeSet;

use serde_json::Value;

use super::error::RepoResult;
use super::repository::Repository;

fn object_name(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|name| matches!(name.len(), 40 | 64) && name.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_owned)
}

fn part_trees(part: &Value) -> impl Iterator<Item = String> {
    let snapshot = object_name(part.get("snapshot"));
    let patch = (part.get("type").and_then(Value::as_str) == Some("patch"))
        .then(|| object_name(part.get("hash")))
        .flatten();
    snapshot.into_iter().chain(patch)
}

pub(crate) fn live_trees(repository: &dyn Repository, workspace: &str) -> RepoResult<Vec<String>> {
    let mut trees = BTreeSet::new();
    for session in repository.sessions(workspace)? {
        trees.extend(object_name(
            session
                .get("revert")
                .and_then(|revert| revert.get("snapshot")),
        ));
        let Some(id) = session.get("id").and_then(Value::as_str) else {
            continue;
        };
        for message in repository.transcript(workspace, id)? {
            let parts = message.get("parts").and_then(Value::as_array);
            trees.extend(parts.into_iter().flatten().flat_map(part_trees));
        }
    }
    for checkpoint in repository.workspace_checkpoints(workspace)? {
        trees.extend(object_name(checkpoint.get("hash")));
    }
    Ok(trees.into_iter().collect())
}
