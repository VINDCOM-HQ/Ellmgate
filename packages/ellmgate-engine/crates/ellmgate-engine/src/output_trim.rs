use serde_json::{Value, json};

use super::budget::ContextBudget;
use super::{CHARS_PER_TOKEN, part_type};
use crate::AppState;
use crate::clock;
use crate::session;

const RETAINED_OUTPUT_SHARE: f64 = 0.25;
const WORTHWHILE_RECLAIM_SHARE: f64 = 0.1;
const RECENT_TURNS_KEPT: usize = 1;
const PINNED_TOOLS: &[&str] = &["skill", "task"];
pub(crate) const CLEARED_OUTPUT: &str = "[Output cleared to free context space]";

fn prune_enabled(directory: &str) -> bool {
    crate::config_get::config_get_internal(directory)
        .get("compaction")
        .and_then(|compaction| compaction.get("prune"))
        .and_then(Value::as_bool)
        != Some(false)
}

fn estimate_text_tokens(text: &str) -> i64 {
    ((text.chars().count() as f64) / CHARS_PER_TOKEN)
        .round()
        .max(0.0) as i64
}

fn info_str<'a>(message: &'a Value, key: &str) -> &'a str {
    message
        .get("info")
        .and_then(|info| info.get(key))
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn is_summary(message: &Value) -> bool {
    info_str(message, "role") == "assistant"
        && message
            .get("info")
            .and_then(|info| info.get("summary"))
            .and_then(Value::as_bool)
            .unwrap_or(false)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct TrimPolicy {
    retained: i64,
    worthwhile: i64,
}

impl TrimPolicy {
    pub(crate) fn for_prompt_budget(budget: i64) -> Self {
        let share = |ratio: f64| ((budget.max(0) as f64) * ratio).floor() as i64;
        Self {
            retained: share(RETAINED_OUTPUT_SHARE),
            worthwhile: share(WORTHWHILE_RECLAIM_SHARE).max(1),
        }
    }
}

struct ToolOutput<'a> {
    part: &'a Value,
    tokens: i64,
    clearable: bool,
}

fn live_output(part: &Value) -> Option<&str> {
    let state = part.get("state")?;
    let completed = state.get("status").and_then(Value::as_str) == Some("completed");
    let cleared = state
        .get("time")
        .and_then(|time| time.get("compacted"))
        .is_some_and(|stamp| !stamp.is_null());
    (part_type(part) == "tool" && completed && !cleared)
        .then(|| state.get("output").and_then(Value::as_str).unwrap_or(""))
}

fn is_pinned(part: &Value) -> bool {
    let tool = part.get("tool").and_then(Value::as_str).unwrap_or("");
    PINNED_TOOLS.contains(&tool)
}

fn recent_turns_start(messages: &[Value]) -> usize {
    messages
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, message)| info_str(message, "role") == "user")
        .nth(RECENT_TURNS_KEPT - 1)
        .map(|(index, _)| index)
        .unwrap_or(0)
}

fn outputs_newest_first(messages: &[Value]) -> Vec<ToolOutput<'_>> {
    let boundary = messages
        .iter()
        .rposition(is_summary)
        .map_or(0, |index| index + 1);
    let recent = recent_turns_start(messages);
    messages
        .iter()
        .enumerate()
        .skip(boundary)
        .rev()
        .flat_map(|(index, message)| {
            message
                .get("parts")
                .and_then(Value::as_array)
                .map(|parts| parts.as_slice())
                .unwrap_or_default()
                .iter()
                .rev()
                .filter_map(move |part| {
                    live_output(part).map(|output| ToolOutput {
                        part,
                        tokens: estimate_text_tokens(output),
                        clearable: index < recent && !is_pinned(part),
                    })
                })
        })
        .collect()
}

pub(crate) fn outputs_to_clear(messages: &[Value], policy: TrimPolicy) -> Vec<Value> {
    let (_, cleared, reclaimed) = outputs_newest_first(messages).into_iter().fold(
        (0_i64, Vec::new(), 0_i64),
        |(held, cleared, reclaimed), output| {
            let held = held + output.tokens;
            if output.clearable && held > policy.retained {
                let cleared = cleared.into_iter().chain([output.part.clone()]).collect();
                (held, cleared, reclaimed + output.tokens)
            } else {
                (held, cleared, reclaimed)
            }
        },
    );
    if reclaimed < policy.worthwhile {
        return Vec::new();
    }
    cleared
}

pub(crate) fn merge_compacted_time(existing_time: &Value, compacted_at: u64) -> Value {
    let mut merged = existing_time.as_object().cloned().unwrap_or_default();
    merged.insert(String::from("compacted"), json!(compacted_at));
    Value::Object(merged)
}

fn cleared_part(part: &Value, compacted_at: u64) -> Option<Value> {
    let mut fields = part.as_object()?.clone();
    let mut state = fields
        .get("state")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let time = merge_compacted_time(state.get("time").unwrap_or(&Value::Null), compacted_at);
    state.insert(String::from("time"), time);
    state.insert(String::from("output"), json!(CLEARED_OUTPUT));
    fields.insert(String::from("state"), Value::Object(state));
    Some(Value::Object(fields))
}

fn session_prompt_budget(directory: &str, messages: &[Value]) -> i64 {
    let limit = messages
        .iter()
        .rev()
        .find(|message| {
            info_str(message, "role") == "assistant" && !info_str(message, "modelId").is_empty()
        })
        .map(|message| {
            crate::providers::model_limit(
                directory,
                info_str(message, "providerId"),
                info_str(message, "modelId"),
            )
        })
        .unwrap_or(Value::Null);
    ContextBudget::declared_or_assumed(&limit).prompt_budget()
}

pub(crate) fn trim_stale_outputs(state: &AppState, directory: &str, session_id: &str) {
    if !prune_enabled(directory) {
        return;
    }
    let messages = session::assemble_messages(state, directory, session_id);
    let budget = session_prompt_budget(directory, &messages);
    let plan = outputs_to_clear(&messages, TrimPolicy::for_prompt_budget(budget));
    if plan.is_empty() {
        tracing::debug!(
            session_id,
            budget,
            "prune: old tool output is within its share"
        );
        return;
    }
    let compacted_at = clock::now_ms();
    tracing::info!(
        session_id,
        count = plan.len(),
        budget,
        "prune: clearing old tool output beyond its share of the window"
    );
    plan.iter()
        .filter_map(|part| cleared_part(part, compacted_at))
        .for_each(|part| session::update_part(state, directory, &part, None));
}

#[cfg(test)]
#[path = "output_trim_tests.rs"]
mod tests;
