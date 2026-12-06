use serde_json::{Value, json};

fn part_type(part: &Value) -> &str {
    part.get("type").and_then(Value::as_str).unwrap_or("")
}

fn user_message(parts: &[Value]) -> Option<Value> {
    let mut content = String::new();
    let mut has_part = false;
    for part in parts {
        match part_type(part) {
            "text" => {
                let ignored = part
                    .get("ignored")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if !ignored {
                    content.push_str(part.get("text").and_then(Value::as_str).unwrap_or(""));
                    has_part = true;
                }
            }
            "file" => {
                let mime = part.get("mime").and_then(Value::as_str).unwrap_or("");
                if mime != "text/plain" && mime != "application/x-directory" {
                    has_part = true;
                }
            }
            "compaction" => {
                content.push_str("What did we do so far?");
                has_part = true;
            }
            "subtask" => {
                content.push_str("The following tool was executed by the user");
                has_part = true;
            }
            _ => {}
        }
    }
    if has_part {
        Some(json!({ "role": "user", "content": content }))
    } else {
        None
    }
}

fn tool_result_content(state: &Value) -> String {
    match state.get("status").and_then(Value::as_str).unwrap_or("") {
        "completed" => {
            let compacted = state
                .get("time")
                .and_then(|time| time.get("compacted"))
                .map(is_truthy)
                .unwrap_or(false);
            if compacted {
                String::from(crate::compaction::CLEARED_OUTPUT)
            } else {
                state
                    .get("output")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            }
        }
        "error" => state
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        "pending" | "running" => String::from("[Tool execution was interrupted]"),
        _ => String::new(),
    }
}

fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().map(|float| float != 0.0).unwrap_or(false),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

fn is_tool_state(status: &str) -> bool {
    matches!(status, "completed" | "error" | "pending" | "running")
}

fn flush_assistant_block(block: &[&Value], out: &mut Vec<Value>) {
    if block.is_empty() {
        return;
    }
    let mut text = String::new();
    let mut tool_calls: Vec<Value> = Vec::new();
    let mut tool_results: Vec<Value> = Vec::new();

    for part in block {
        match part_type(part) {
            "text" => text.push_str(part.get("text").and_then(Value::as_str).unwrap_or("")),
            "tool" if crate::gateway_tool_parts::is_gateway_run(part) => {}
            "tool" => {
                let state = part.get("state").cloned().unwrap_or(Value::Null);
                if !is_tool_state(state.get("status").and_then(Value::as_str).unwrap_or("")) {
                    continue;
                }
                let call_id = part.get("callId").and_then(Value::as_str).unwrap_or("");
                let name = part.get("tool").and_then(Value::as_str).unwrap_or("");
                let arguments = state
                    .get("input")
                    .map(|input| serde_json::to_string(input).unwrap_or_default())
                    .unwrap_or_default();
                tool_calls.push(json!({
                    "id": call_id,
                    "type": "function",
                    "function": { "name": name, "arguments": arguments },
                }));
                tool_results.push(json!({
                    "role": "tool",
                    "toolCallId": call_id,
                    "content": tool_result_content(&state),
                }));
            }
            _ => {}
        }
    }

    if tool_calls.is_empty() {
        out.push(json!({ "role": "assistant", "content": text }));
    } else {
        if !text.is_empty() {
            out.push(json!({ "role": "assistant", "content": text }));
        }
        out.push(json!({ "role": "assistant", "content": Value::Null, "toolCalls": tool_calls }));
    }
    out.extend(tool_results);
}

fn assistant_messages(info: &Value, parts: &[Value], out: &mut Vec<Value>) {
    if let Some(error) = info.get("error").filter(|error| !error.is_null()) {
        let is_aborted = error.get("name").and_then(Value::as_str)
            == Some(crate::turn_gate::TURN_CANCELLED_ERROR_NAME);
        let has_salvageable = parts
            .iter()
            .any(|part| !matches!(part_type(part), "step-start" | "reasoning"));
        if !(is_aborted && has_salvageable) {
            return;
        }
    }

    let mut block: Vec<&Value> = Vec::new();
    for part in parts {
        if part_type(part) == "step-start" {
            flush_assistant_block(&block, out);
            block.clear();
        } else {
            block.push(part);
        }
    }
    flush_assistant_block(&block, out);
}

pub fn to_gateway_messages(messages: &[Value]) -> Vec<Value> {
    to_gateway_messages_with_files(messages, &[])
}

fn with_files(message: Option<Value>, files: &[Value]) -> Option<Value> {
    if files.is_empty() {
        return message;
    }
    let mut message = message.unwrap_or_else(|| json!({ "role": "user", "content": "" }));
    if let Value::Object(map) = &mut message {
        map.insert(String::from("attachments"), Value::Array(files.to_vec()));
    }
    Some(message)
}

pub fn to_gateway_messages_with_files(messages: &[Value], files: &[Vec<Value>]) -> Vec<Value> {
    let mut out = Vec::new();
    for (index, message) in messages.iter().enumerate() {
        let Some(parts) = message.get("parts").and_then(Value::as_array) else {
            continue;
        };
        if parts.is_empty() {
            continue;
        }
        let info = message.get("info").cloned().unwrap_or(Value::Null);
        match info.get("role").and_then(Value::as_str).unwrap_or("") {
            "user" => {
                let attached = files.get(index).map_or(&[][..], Vec::as_slice);
                if let Some(message) = with_files(user_message(parts), attached) {
                    out.push(message);
                }
            }
            "assistant" => assistant_messages(&info, parts, &mut out),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: &str, parts: Value) -> Value {
        json!({ "info": { "role": role }, "parts": parts })
    }

    #[test]
    fn user_text_concatenated() {
        let input = vec![msg(
            "user",
            json!([{ "type": "text", "text": "hello " }, { "type": "text", "text": "world" }]),
        )];
        assert_eq!(
            to_gateway_messages(&input),
            vec![json!({ "role": "user", "content": "hello world" })]
        );
    }

    #[test]
    fn user_ignored_text_skipped_and_files_left_to_the_turn_attachments() {
        let input = vec![msg(
            "user",
            json!([
                { "type": "text", "text": "keep", "ignored": false },
                { "type": "text", "text": "drop", "ignored": true },
                { "type": "file", "mime": "image/png", "url": "data:..." }
            ]),
        )];
        assert_eq!(
            to_gateway_messages(&input),
            vec![json!({ "role": "user", "content": "keep" })]
        );
    }

    #[test]
    fn assistant_text_only() {
        let input = vec![msg("assistant", json!([{ "type": "text", "text": "hi" }]))];
        assert_eq!(
            to_gateway_messages(&input),
            vec![json!({ "role": "assistant", "content": "hi" })]
        );
    }

    #[test]
    fn assistant_reasoning_dropped() {
        let input = vec![msg(
            "assistant",
            json!([{ "type": "reasoning", "text": "thinking" }, { "type": "text", "text": "answer" }]),
        )];
        assert_eq!(
            to_gateway_messages(&input),
            vec![json!({ "role": "assistant", "content": "answer" })]
        );
    }

    #[test]
    fn assistant_tool_call_and_result() {
        let input = vec![msg(
            "assistant",
            json!([
                { "type": "text", "text": "let me check" },
                {
                    "type": "tool",
                    "callId": "call_1",
                    "tool": "bash",
                    "state": { "status": "completed", "input": { "command": "ls" }, "output": "file.txt" }
                }
            ]),
        )];
        assert_eq!(
            to_gateway_messages(&input),
            vec![
                json!({ "role": "assistant", "content": "let me check" }),
                json!({
                    "role": "assistant",
                    "content": null,
                    "toolCalls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": { "name": "bash", "arguments": "{\"command\":\"ls\"}" }
                    }]
                }),
                json!({ "role": "tool", "toolCallId": "call_1", "content": "file.txt" }),
            ]
        );
    }

    #[test]
    fn compacted_tool_result_uses_the_engine_cleared_wording() {
        let input = vec![msg(
            "assistant",
            json!([{
                "type": "tool",
                "callId": "call_1",
                "tool": "read",
                "state": {
                    "status": "completed",
                    "input": {},
                    "output": "original output",
                    "time": { "start": 1, "compacted": 9 }
                }
            }]),
        )];
        let sent = to_gateway_messages(&input);
        let result = sent
            .iter()
            .find(|message| message["role"] == "tool")
            .map(|message| message["content"].clone());
        assert_eq!(result, Some(json!(crate::compaction::CLEARED_OUTPUT)));
    }

    #[test]
    fn step_start_splits_blocks() {
        let input = vec![msg(
            "assistant",
            json!([
                { "type": "text", "text": "a" },
                { "type": "step-start" },
                { "type": "text", "text": "b" }
            ]),
        )];
        assert_eq!(
            to_gateway_messages(&input),
            vec![
                json!({ "role": "assistant", "content": "a" }),
                json!({ "role": "assistant", "content": "b" }),
            ]
        );
    }

    #[test]
    fn errored_assistant_skipped_unless_aborted_with_parts() {
        let errored = json!({
            "info": { "role": "assistant", "error": { "name": "ProviderRequestFailed" } },
            "parts": [{ "type": "text", "text": "partial" }]
        });
        assert_eq!(to_gateway_messages(&[errored]), Vec::<Value>::new());

        let aborted = json!({
            "info": { "role": "assistant", "error": { "name": "TurnCancelled" } },
            "parts": [{ "type": "text", "text": "partial" }]
        });
        assert_eq!(
            to_gateway_messages(&[aborted]),
            vec![json!({ "role": "assistant", "content": "partial" })]
        );
    }
}
