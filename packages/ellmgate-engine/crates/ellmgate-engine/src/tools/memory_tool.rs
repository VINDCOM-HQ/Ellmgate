use std::collections::HashSet;

use serde_json::{Map, Value, json};

use ellmgate_engine_api::tool_metadata::{RecallMetadata, RememberMetadata};

use super::{ToolContext, ToolResult};
use crate::memory::{self, MAX_HALL_CHARS, NewFact, WriteRejection};
use crate::storage::Storage;

pub const REMEMBER_DESCRIPTION: &str = include_str!("../../assets/tools/remember.txt");
pub const RECALL_DESCRIPTION: &str = include_str!("../../assets/tools/recall.txt");
pub const REMEMBER_PARAMETERS: &str = r##"{"type":"object","properties":{"hall":{"type":"string","minLength":1,"maxLength":64,"description":"Category for the fact. Use one of the suggested halls (preferences, team, decisions, blockers, tech_stack, conventions, glossary, tasks) when it fits, or invent a new one. Lowercase + underscores recommended."},"text":{"type":"string","minLength":1,"maxLength":2000,"description":"The fact itself. Keep it short, specific, and stand-alone — it should make sense to a future session that has none of the current context."}},"required":["hall","text"],"additionalProperties":false}"##;
pub const RECALL_PARAMETERS: &str = r##"{"type":"object","properties":{"query":{"type":"string","minLength":1,"maxLength":500,"description":"Free-form natural-language query. The system tokenises and matches against stored facts via BM25 ranking, with optional embedding similarity when configured."},"halls":{"description":"Optional list of halls to restrict the search to. Leave empty to search all halls. Common halls: preferences, team, decisions, blockers, tech_stack, conventions, glossary, tasks.","type":"array","items":{"type":"string"}},"k":{"description":"Maximum number of results to return. Default 10. Cap 50.","type":"integer","minimum":1,"maximum":50}},"required":["query"],"additionalProperties":false}"##;

const MAX_QUERY_CHARS: usize = 500;
const MAX_RECALL_HALLS: usize = 16;
const DEFAULT_RECALL_LIMIT: i64 = 10;
const MAX_RECALL_LIMIT: i64 = 50;
const SESSION_PREFIX_CHARS: usize = 8;

struct RecallRequest<'a> {
    query: &'a str,
    halls: Option<Vec<String>>,
    limit: i64,
}

pub fn definitions(directory: &str) -> Vec<Value> {
    definitions_for(&crate::config_get::config_get_internal(directory))
}

pub fn definitions_for(config: &Value) -> Vec<Value> {
    if !memory::is_enabled(config) {
        return Vec::new();
    }
    vec![
        definition("remember", REMEMBER_DESCRIPTION, REMEMBER_PARAMETERS),
        definition("recall", RECALL_DESCRIPTION, RECALL_PARAMETERS),
    ]
}

fn definition(name: &str, description: &str, parameters: &str) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": serde_json::from_str::<Value>(parameters).unwrap_or_else(|_| json!({})),
        }
    })
}

pub fn remember_permission(args: &Value) -> (String, Vec<String>, Vec<String>) {
    let permission = String::from("remember");
    match args.get("hall").and_then(Value::as_str) {
        Some(hall) => {
            let pattern = memory::normalize_hall(hall);
            (permission, vec![pattern.clone()], vec![pattern])
        }
        None => (permission, vec![String::from("*")], Vec::new()),
    }
}

pub fn recall_permission() -> (String, Vec<String>, Vec<String>) {
    (
        String::from("recall"),
        vec![String::from("*")],
        vec![String::from("*")],
    )
}

pub fn remember(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let config = crate::config_get::config_get_internal(&ctx.directory);
    ensure_enabled(&config)?;
    remember_with(&Storage::resolve()?, &config, args, ctx)
}

pub fn recall(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let config = crate::config_get::config_get_internal(&ctx.directory);
    ensure_enabled(&config)?;
    recall_with(&Storage::resolve()?, &config, args, ctx)
}

fn ensure_enabled(config: &Value) -> anyhow::Result<()> {
    if memory::is_enabled(config) {
        Ok(())
    } else {
        Err(anyhow::anyhow!(WriteRejection::Disabled.to_string()))
    }
}

fn arguments<'a>(args: &'a Value, allowed: &[&str]) -> anyhow::Result<&'a Map<String, Value>> {
    let map = args
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Invalid arguments: expected an object"))?;
    if map.keys().any(|key| !allowed.contains(&key.as_str())) {
        anyhow::bail!(
            "Invalid arguments: only {} are accepted",
            allowed.join(", ")
        );
    }
    Ok(map)
}

fn required_text<'a>(map: &'a Map<String, Value>, key: &str) -> anyhow::Result<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("Invalid arguments: \"{key}\" must be a string"))
}

fn non_empty(value: &str) -> Option<&str> {
    Some(value).filter(|candidate| !candidate.is_empty())
}

fn text_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub(crate) fn remember_with(
    storage: &Storage,
    config: &Value,
    args: &Value,
    ctx: &ToolContext,
) -> anyhow::Result<ToolResult> {
    ensure_enabled(config)?;
    let map = arguments(args, &["hall", "text"])?;
    let fact = NewFact {
        hall: required_text(map, "hall")?,
        text: required_text(map, "text")?,
        source_session: non_empty(&ctx.session_id),
        source_message: non_empty(&ctx.message_id),
    };
    let workspace = memory::workspace_key(&ctx.directory);
    match memory::remember(storage, config, &workspace, &fact) {
        Ok(stored) => {
            let id = text_field(&stored, "id");
            let hall = text_field(&stored, "hall");
            tracing::info!(
                session_id = %ctx.session_id,
                hall = memory::loggable_hall(&hall),
                fact_id = %id,
                chars = text_field(&stored, "text").chars().count(),
                "memory: fact stored"
            );
            Ok(ToolResult {
                title: format!("remembered ({hall})"),
                output: format!("Saved to workspace memory under hall \"{hall}\". Fact id: {id}"),
                metadata: Some(super::ToolMetadata::Remember(RememberMetadata {
                    fact_id: id,
                    hall,
                })),
            })
        }
        Err(rejection) => {
            tracing::warn!(
                session_id = %ctx.session_id,
                reason = rejection.code(),
                "memory: write refused"
            );
            Err(anyhow::anyhow!(
                "Could not save fact to memory: {rejection}"
            ))
        }
    }
}

fn halls_error() -> anyhow::Error {
    anyhow::anyhow!("Invalid arguments: \"halls\" must be an array of strings")
}

fn parse_halls(value: Option<&Value>) -> anyhow::Result<Option<Vec<String>>> {
    let entries = match value {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Array(entries)) => entries,
        Some(_) => return Err(halls_error()),
    };
    if entries.len() > MAX_RECALL_HALLS {
        anyhow::bail!("Invalid arguments: at most {MAX_RECALL_HALLS} halls may be given");
    }
    entries
        .iter()
        .map(|entry| {
            let hall = entry.as_str().ok_or_else(halls_error)?;
            if hall.trim().chars().count() > MAX_HALL_CHARS {
                anyhow::bail!(
                    "Invalid arguments: hall names are limited to {MAX_HALL_CHARS} characters"
                );
            }
            Ok(memory::normalize_hall(hall))
        })
        .collect::<anyhow::Result<Vec<String>>>()
        .map(Some)
}

fn parse_limit(value: Option<&Value>) -> anyhow::Result<i64> {
    let Some(value) = value.filter(|candidate| !candidate.is_null()) else {
        return Ok(DEFAULT_RECALL_LIMIT);
    };
    let whole = value.as_i64().or_else(|| {
        value
            .as_f64()
            .filter(|number| number.fract() == 0.0 && number.abs() <= MAX_RECALL_LIMIT as f64)
            .map(|number| number as i64)
    });
    whole
        .filter(|number| (1..=MAX_RECALL_LIMIT).contains(number))
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Invalid arguments: \"k\" must be a whole number from 1 to {MAX_RECALL_LIMIT}"
            )
        })
}

fn parse_recall(args: &Value) -> anyhow::Result<RecallRequest<'_>> {
    let map = arguments(args, &["query", "halls", "k"])?;
    let query = required_text(map, "query")?.trim();
    if query.is_empty() {
        anyhow::bail!("Invalid arguments: \"query\" must not be empty");
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        anyhow::bail!("Invalid arguments: \"query\" is limited to {MAX_QUERY_CHARS} characters");
    }
    Ok(RecallRequest {
        query,
        halls: parse_halls(map.get("halls"))?,
        limit: parse_limit(map.get("k"))?,
    })
}

pub(crate) fn recall_with(
    storage: &Storage,
    config: &Value,
    args: &Value,
    ctx: &ToolContext,
) -> anyhow::Result<ToolResult> {
    ensure_enabled(config)?;
    let request = parse_recall(args)?;
    let workspace = memory::workspace_key(&ctx.directory);
    let excluded = memory::excluded_halls(config)
        .ok_or_else(|| anyhow::anyhow!(WriteRejection::PolicyInvalid.to_string()))?;
    let results = memory::recall(
        storage,
        &workspace,
        request.query,
        request.halls.as_deref(),
        Some(request.limit),
        &excluded,
    );
    tracing::debug!(
        session_id = %ctx.session_id,
        results = results.len(),
        "memory: recall"
    );
    if results.is_empty() {
        return Ok(ToolResult {
            title: String::from("no matching facts"),
            output: String::from(
                "No facts in workspace memory match this query. The workspace may not have saved facts on this topic yet.",
            ),
            metadata: Some(super::ToolMetadata::Recall(RecallMetadata {
                count: 0,
                halls: Vec::new(),
            })),
        });
    }
    Ok(render_results(&results))
}

fn provenance(fact: &Value, now: u64) -> String {
    let created = fact.get("createdAt").and_then(Value::as_u64).unwrap_or(now);
    let age = humanize_age(now.saturating_sub(created));
    let session: String = text_field(fact, "sourceSessionId")
        .chars()
        .take(SESSION_PREFIX_CHARS)
        .collect();
    if session.is_empty() {
        format!("saved {age}")
    } else {
        format!("saved {age}, session {session}")
    }
}

fn render_results(results: &[(Value, f64)]) -> ToolResult {
    let now = crate::clock::now_ms();
    let count = results.len();
    let noun = if count == 1 { "fact" } else { "facts" };
    let mut lines: Vec<String> = vec![format!("Found {count} matching {noun}:"), String::new()];
    let mut halls: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (fact, _) in results {
        let hall = text_field(fact, "hall");
        lines.push(format!("[{hall}] {}", text_field(fact, "text")));
        lines.push(format!("  ({})", provenance(fact, now)));
        lines.push(String::new());
        if seen.insert(hall.clone()) {
            halls.push(hall);
        }
    }
    ToolResult {
        title: format!("{count} {noun}"),
        output: lines.join("\n"),
        metadata: Some(super::ToolMetadata::Recall(RecallMetadata {
            count: count as u64,
            halls,
        })),
    }
}

fn humanize_age(elapsed_ms: u64) -> String {
    let minutes = elapsed_ms / 60_000;
    let hours = minutes / 60;
    let days = hours / 24;
    if minutes < 1 {
        String::from("just now")
    } else if minutes < 60 {
        format!("{minutes}m ago")
    } else if hours < 24 {
        format!("{hours}h ago")
    } else if days < 30 {
        format!("{days}d ago")
    } else if days < 365 {
        format!("{}mo ago", days / 30)
    } else {
        format!("{}y ago", days / 365)
    }
}

#[cfg(test)]
mod age_tests {
    use super::humanize_age;

    #[test]
    fn ages_are_humanised_by_magnitude() {
        assert_eq!(humanize_age(0), "just now");
        assert_eq!(humanize_age(5 * 60_000), "5m ago");
        assert_eq!(humanize_age(3 * 3_600_000), "3h ago");
        assert_eq!(humanize_age(2 * 86_400_000), "2d ago");
        assert_eq!(humanize_age(60 * 86_400_000), "2mo ago");
        assert_eq!(humanize_age(800 * 86_400_000), "2y ago");
    }
}
