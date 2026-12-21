use super::*;

pub(crate) const SCOPE_PERMISSION: &str = "subagent_scope";
pub(crate) const SCOPE_MARKER: &str = "delegationScope";
pub(crate) const SCOPE_UNPLACED_PERMISSION: &str = "subagent_scope_unplaced";
pub(crate) const MAX_SCOPE_ENTRIES: usize = 64;
const MAX_SCOPE_LENGTH: usize = 512;

pub(crate) fn scope_required_message() -> String {
    String::from(
        "This agent may only start a sub-agent that changes files with a scope: list the project paths or globs it may change in scope.",
    )
}

pub(crate) fn scope_changed_message() -> String {
    String::from(
        "A resumed sub-agent keeps the scope it was started with. Resume it without a scope or with the same one, or start a new sub-agent.",
    )
}

fn invalid_scope_message(entry: &str) -> String {
    format!(
        "Invalid scope entry {entry:?}: use project-relative paths or globs, without .., ~ or an absolute path."
    )
}

fn leaves_the_project(entry: &str) -> bool {
    let bytes = entry.as_bytes();
    let drive = bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic();
    entry.starts_with('/')
        || entry.starts_with('~')
        || drive
        || entry.split('/').any(|segment| segment == "..")
}

fn normalised_entry(entry: &str) -> Result<String, String> {
    let slashed = entry.replace('\\', "/");
    let trimmed = slashed.trim_start_matches("./").to_string();
    let unusable = trimmed.is_empty()
        || trimmed.len() > MAX_SCOPE_LENGTH
        || trimmed.contains('\0')
        || leaves_the_project(&trimmed);
    if unusable {
        Err(invalid_scope_message(entry))
    } else {
        Ok(trimmed)
    }
}

pub(crate) fn normalised_scope(scope: &[String]) -> Result<Vec<String>, String> {
    if scope.len() > MAX_SCOPE_ENTRIES {
        return Err(format!(
            "A scope lists at most {MAX_SCOPE_ENTRIES} paths or globs."
        ));
    }
    scope.iter().map(|entry| normalised_entry(entry)).collect()
}

fn marked(rule: Value) -> Value {
    match rule {
        Value::Object(mut fields) => {
            fields.insert(String::from(SCOPE_MARKER), Value::Bool(true));
            Value::Object(fields)
        }
        other => other,
    }
}

fn joined(worktree: &str, glob: &str) -> String {
    format!(
        "{}/{glob}",
        worktree.replace('\\', "/").trim_end_matches('/')
    )
}

const SCOPE_ROOT: &str = "scopeRoot";
const OUTSIDE_THE_WORKTREE: [&str; 4] = ["../*", "/*", "\\*", "*:*"];

fn edit_rule(pattern: &str, action: &str) -> Value {
    json!({ "permission": "edit", "pattern": pattern, "action": action })
}

fn rooted(mut rule: Value, worktree: &str) -> Value {
    if let Some(fields) = rule.as_object_mut() {
        fields.insert(
            String::from(SCOPE_ROOT),
            json!(joined(worktree, "").trim_end_matches('/')),
        );
    }
    rule
}

pub(crate) fn scope_rules(scope: &[String], worktree: &str) -> Vec<Value> {
    let allows = scope
        .iter()
        .map(|glob| rooted(edit_rule(glob, "allow"), worktree));
    let outside = OUTSIDE_THE_WORKTREE
        .iter()
        .map(|pattern| edit_rule(pattern, "deny"));
    std::iter::once(edit_rule("*", "deny"))
        .chain(allows)
        .chain(outside)
        .map(marked)
        .collect()
}

pub(crate) fn scope_bounds(rules: &[Value]) -> Vec<(String, String)> {
    rules
        .iter()
        .filter(|rule| is_scope_allow(rule))
        .filter_map(|rule| {
            let root = rule.get(SCOPE_ROOT).and_then(Value::as_str)?;
            let glob = rule.get("pattern").and_then(Value::as_str)?;
            Some((root.to_string(), glob.to_string()))
        })
        .collect()
}

pub(crate) fn scoped(permission: Value, scope: &[String], worktree: &str) -> Value {
    if scope.is_empty() {
        return permission;
    }
    let mut rules = permission.as_array().cloned().unwrap_or_default();
    rules.extend(scope_rules(scope, worktree));
    Value::Array(rules)
}

pub(crate) fn audited_permission<'a>(matched_rule: &Value, permission: &'a str) -> &'a str {
    if matched_rule.get(SCOPE_MARKER).and_then(Value::as_bool) == Some(true) {
        SCOPE_PERMISSION
    } else {
        permission
    }
}

fn is_scope_allow(rule: &Value) -> bool {
    rule.get(SCOPE_MARKER).and_then(Value::as_bool) == Some(true)
        && rule.get("permission").and_then(Value::as_str) == Some("edit")
        && rule.get("action").and_then(Value::as_str) == Some("allow")
}

pub(crate) fn stored_scope(record: &Value) -> Option<Vec<String>> {
    let scope: Vec<String> = record
        .get("permission")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|rule| is_scope_allow(rule))
        .filter_map(|rule| rule.get("pattern").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    (!scope.is_empty()).then_some(scope)
}

fn sorted(scope: &[String]) -> Vec<String> {
    let mut entries = scope.to_vec();
    entries.sort();
    entries.dedup();
    entries
}

pub(crate) fn scope_kept(stored: Option<&[String]>, requested: &[String]) -> bool {
    requested.is_empty() || stored.is_none_or(|stored| sorted(stored) == sorted(requested))
}

fn too_broad(entry: &str) -> bool {
    matches!(entry, "*" | "**" | "." | "/") || entry.starts_with(['*', '?', '[', '{'])
}

pub(crate) fn scope_refusal(
    directory: &str,
    session_id: &str,
    policy: &crate::harness::limits::DelegationPolicy,
    writer: bool,
    scope: &[String],
) -> Option<anyhow::Error> {
    let unbounded = scope.is_empty() || scope.iter().any(|entry| too_broad(entry));
    (policy.require_scope && writer && unbounded).then(|| {
        refuse(
            directory,
            session_id,
            SCOPE_PERMISSION,
            scope_required_message(),
        )
    })
}

pub(crate) fn resumed_scope_refusal(
    directory: &str,
    session_id: &str,
    record: &Value,
    requested: &[String],
) -> Option<anyhow::Error> {
    let stored = stored_scope(record);
    (!scope_kept(stored.as_deref(), requested)).then(|| {
        refuse(
            directory,
            session_id,
            SCOPE_PERMISSION,
            scope_changed_message(),
        )
    })
}

#[cfg(test)]
#[path = "scope_rules_tests.rs"]
mod tests;
