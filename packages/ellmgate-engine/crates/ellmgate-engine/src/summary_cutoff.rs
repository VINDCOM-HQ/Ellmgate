use serde_json::Value;

use super::{has_text_content, part_type};

struct Turn<'a> {
    id: &'a str,
    role: &'a str,
    reply_to: &'a str,
    parts: &'a [Value],
    info: &'a Value,
}

impl<'a> Turn<'a> {
    fn read(message: &'a Value) -> Self {
        let info = message.get("info").unwrap_or(&Value::Null);
        let text = |key: &str| info.get(key).and_then(Value::as_str).unwrap_or("");
        Self {
            id: text("id"),
            role: text("role"),
            reply_to: text("parentId"),
            parts: message
                .get("parts")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]),
            info,
        }
    }

    fn requests_compaction(&self) -> bool {
        self.role == "user"
            && self
                .parts
                .iter()
                .any(|part| part_type(part) == "compaction")
    }

    fn is_usable_summary(&self) -> bool {
        self.role == "assistant"
            && self.info.get("summary").and_then(Value::as_bool) == Some(true)
            && reached_a_finish(self.info.get("finish"))
            && has_text_content(self.parts)
    }
}

fn reached_a_finish(finish: Option<&Value>) -> bool {
    match finish {
        None | Some(Value::Null) => false,
        Some(Value::String(reason)) => !reason.is_empty(),
        Some(_) => true,
    }
}

fn answered_later(turns: &[Turn], position: usize) -> bool {
    let request = turns[position].id;
    turns[position + 1..]
        .iter()
        .any(|turn| turn.is_usable_summary() && turn.reply_to == request)
}

fn latest_summarised_request(history: &[Value]) -> Option<usize> {
    let turns: Vec<Turn> = history.iter().map(Turn::read).collect();
    (0..turns.len())
        .rev()
        .find(|&position| turns[position].requests_compaction() && answered_later(&turns, position))
}

pub(crate) fn since_last_summary(history: Vec<Value>) -> Vec<Value> {
    match latest_summarised_request(&history) {
        Some(start) => history.into_iter().skip(start).collect(),
        None => history,
    }
}

#[cfg(test)]
#[path = "summary_cutoff_tests.rs"]
mod tests;
