use ellmgate_engine_api::block::{
    AttachmentBlock, MessageBlock, ToolAttachment, ToolCallBlock, ToolCallProgress, ToolExecutor,
};
use ellmgate_engine_api::tool_metadata::ToolMetadata;
use ellmgate_engine_api::{Timestamp, TokenUsage};
use serde_json::{Map, Value, json};

use super::input::{insert_some, model_record, origin_record, span_record};

fn usage_record(usage: &TokenUsage) -> Value {
    json!({
        "input": usage.input_tokens,
        "output": usage.output_tokens,
        "reasoning": usage.reasoning_tokens,
        "cache": { "read": usage.cache_read_tokens, "write": usage.cache_write_tokens },
    })
}

fn time_record(entries: &[(&str, Option<Timestamp>)]) -> Option<Value> {
    let time: Map<String, Value> = entries
        .iter()
        .filter_map(|(key, value)| {
            value.map(|value| ((*key).to_string(), json!(value.as_millis())))
        })
        .collect();
    (!time.is_empty()).then_some(Value::Object(time))
}

fn metadata_record(metadata: Option<&ToolMetadata>) -> Option<Value> {
    metadata.and_then(|metadata| serde_json::to_value(metadata).ok())
}

fn base(id: &str, session_id: &str, message_id: &str, kind: &str) -> Map<String, Value> {
    let mut part = Map::new();
    part.insert("id".into(), json!(id));
    part.insert("sessionId".into(), json!(session_id));
    part.insert("messageId".into(), json!(message_id));
    part.insert("type".into(), json!(kind));
    part
}

fn attachment_record(block: &AttachmentBlock) -> Value {
    let mut part = base(&block.id, &block.session_id, &block.message_id, "file");
    part.insert("mime".into(), json!(block.media_type));
    part.insert("url".into(), json!(block.url));
    insert_some(
        &mut part,
        "filename",
        block.file_name.clone().map(Value::from),
    );
    insert_some(
        &mut part,
        "source",
        block.origin.as_ref().map(origin_record),
    );
    Value::Object(part)
}

fn tool_state(progress: &ToolCallProgress) -> Value {
    match progress {
        ToolCallProgress::Queued(queued) => json!({
            "status": "pending",
            "input": queued.input,
            "raw": queued.raw_input,
        }),
        ToolCallProgress::Running(running) => {
            let mut state = Map::new();
            state.insert("status".into(), json!("running"));
            state.insert("input".into(), Value::Object(running.input.clone()));
            state.insert(
                "time".into(),
                json!({ "start": running.started_at.as_millis() }),
            );
            insert_some(&mut state, "title", running.title.clone().map(Value::from));
            Value::Object(state)
        }
        ToolCallProgress::Succeeded(done) => {
            let mut state = Map::new();
            state.insert("status".into(), json!("completed"));
            state.insert("input".into(), Value::Object(done.input.clone()));
            state.insert("output".into(), json!(done.output));
            state.insert("title".into(), json!(done.title));
            insert_some(
                &mut state,
                "metadata",
                metadata_record(done.metadata.as_ref()),
            );
            insert_some(
                &mut state,
                "time",
                time_record(&[
                    ("start", Some(done.started_at)),
                    ("end", Some(done.ended_at)),
                    ("compacted", done.compacted_at),
                ]),
            );
            insert_some(
                &mut state,
                "attachments",
                done.attachments.as_ref().map(|items| {
                    Value::Array(
                        items
                            .iter()
                            .map(|ToolAttachment::Attachment(block)| attachment_record(block))
                            .collect(),
                    )
                }),
            );
            Value::Object(state)
        }
        ToolCallProgress::Failed(failed) => {
            let mut state = Map::new();
            state.insert("status".into(), json!("error"));
            state.insert("input".into(), Value::Object(failed.input.clone()));
            state.insert("error".into(), json!(failed.error_message));
            state.insert(
                "failure".into(),
                json!(crate::tool_refusal::failure_wire(failed.failure)),
            );
            if let Some(feedback) = &failed.feedback {
                state.insert("feedback".into(), json!(feedback));
            }
            if let Some(source) = failed.refusal_source {
                state.insert(
                    "refusalSource".into(),
                    json!(crate::tool_refusal::refusal_source_wire(source)),
                );
            }
            if let Some(class) = failed.refusal_class {
                state.insert("refusalClass".into(), json!(class.as_str()));
            }
            if let Some(detail) = &failed.policy_detail {
                state.insert("policyDetail".into(), json!(detail));
            }
            state.insert(
                "time".into(),
                json!({ "start": failed.started_at.as_millis(), "end": failed.ended_at.as_millis() }),
            );
            insert_some(
                &mut state,
                "metadata",
                metadata_record(failed.metadata.as_ref()),
            );
            Value::Object(state)
        }
    }
}

fn tool_record(block: &ToolCallBlock) -> Value {
    let mut part = base(&block.id, &block.session_id, &block.message_id, "tool");
    part.insert("callId".into(), json!(block.call_id));
    part.insert("tool".into(), json!(block.tool_name));
    part.insert("state".into(), tool_state(&block.progress));
    if block.executor == ToolExecutor::Gateway {
        part.insert(
            "executor".into(),
            json!(crate::gateway_tool_parts::GATEWAY_EXECUTOR),
        );
    }
    Value::Object(part)
}

pub(crate) fn block_record(block: &MessageBlock) -> Option<Value> {
    Some(match block {
        MessageBlock::Text(text) => {
            let mut part = base(&text.id, &text.session_id, &text.message_id, "text");
            part.insert("text".into(), json!(text.text));
            insert_some(&mut part, "synthetic", text.synthetic.map(Value::from));
            insert_some(&mut part, "ignored", text.ignored.map(Value::from));
            insert_some(
                &mut part,
                "time",
                time_record(&[("start", text.started_at), ("end", text.ended_at)]),
            );
            Value::Object(part)
        }
        MessageBlock::Reasoning(reasoning) => {
            let mut part = base(
                &reasoning.id,
                &reasoning.session_id,
                &reasoning.message_id,
                "reasoning",
            );
            part.insert("text".into(), json!(reasoning.text));
            insert_some(
                &mut part,
                "time",
                time_record(&[
                    ("start", Some(reasoning.started_at)),
                    ("end", reasoning.ended_at),
                ]),
            );
            Value::Object(part)
        }
        MessageBlock::Attachment(attachment) => attachment_record(attachment),
        MessageBlock::ToolCall(tool) => tool_record(tool),
        MessageBlock::StepStarted(step) => {
            let mut part = base(&step.id, &step.session_id, &step.message_id, "step-start");
            insert_some(
                &mut part,
                "snapshot",
                step.snapshot_ref.clone().map(Value::from),
            );
            Value::Object(part)
        }
        MessageBlock::StepFinished(step) => {
            let mut part = base(&step.id, &step.session_id, &step.message_id, "step-finish");
            part.insert("reason".into(), json!(step.finish_reason));
            part.insert("cost".into(), json!(step.cost));
            part.insert("tokens".into(), usage_record(&step.usage));
            insert_some(
                &mut part,
                "snapshot",
                step.snapshot_ref.clone().map(Value::from),
            );
            Value::Object(part)
        }
        MessageBlock::WorkspaceSnapshot(snapshot) => {
            let mut part = base(
                &snapshot.id,
                &snapshot.session_id,
                &snapshot.message_id,
                "snapshot",
            );
            part.insert("snapshot".into(), json!(snapshot.snapshot_ref));
            Value::Object(part)
        }
        MessageBlock::FileChanges(changes) => {
            let mut part = base(
                &changes.id,
                &changes.session_id,
                &changes.message_id,
                "patch",
            );
            part.insert("hash".into(), json!(changes.snapshot_ref));
            part.insert("files".into(), json!(changes.paths));
            Value::Object(part)
        }
        MessageBlock::AgentMention(agent) => {
            let mut part = base(&agent.id, &agent.session_id, &agent.message_id, "agent");
            part.insert("name".into(), json!(agent.agent_name));
            insert_some(&mut part, "source", agent.mention.as_ref().map(span_record));
            Value::Object(part)
        }
        MessageBlock::Delegation(task) => {
            let mut part = base(&task.id, &task.session_id, &task.message_id, "subtask");
            part.insert("prompt".into(), json!(task.prompt));
            part.insert("description".into(), json!(task.description));
            part.insert("agent".into(), json!(task.agent_name));
            insert_some(&mut part, "model", task.model.as_ref().map(model_record));
            insert_some(
                &mut part,
                "command",
                task.command_name.clone().map(Value::from),
            );
            Value::Object(part)
        }
        MessageBlock::RetryAttempt(_) | MessageBlock::ContextCompaction(_) => return None,
        MessageBlock::Unsupported(_) => return None,
    })
}
