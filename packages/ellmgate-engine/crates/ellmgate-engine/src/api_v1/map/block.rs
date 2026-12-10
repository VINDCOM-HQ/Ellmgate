use ellmgate_engine_api::block::{
    AgentMentionBlock, AttachmentBlock, AttachmentOrigin, ContextCompactionBlock, DelegationBlock,
    FileChangesBlock, FileOrigin, McpResourceOrigin, MessageBlock, ReasoningBlock, RefusalSource,
    RetryAttemptBlock, StepFinishedBlock, StepStartedBlock, SymbolOrigin, TextBlock, TextPosition,
    TextRange, TextSpan, ToolAttachment, ToolCallBlock, ToolCallFailed, ToolCallProgress,
    ToolCallQueued, ToolCallRunning, ToolCallSucceeded, ToolExecutor, ToolFailure,
    UnsupportedBlock, WorkspaceSnapshotBlock,
};
use ellmgate_engine_api::{JsonObject, ModelRef, Timestamp};
use serde_json::Value;

use super::fields::{
    float, number, object, opt_bool, opt_number, opt_text, order, strings, text, time, typed,
};
use super::usage::token_usage;

struct Header {
    id: String,
    session_id: String,
    message_id: String,
    order: u64,
}

fn header(part: &Value) -> Header {
    Header {
        id: text(part, "id"),
        session_id: text(part, "sessionId"),
        message_id: text(part, "messageId"),
        order: order(part),
    }
}

pub(crate) fn text_span(value: Option<&Value>) -> Option<TextSpan> {
    let value = value?;
    Some(TextSpan {
        value: text(value, "value"),
        start: number(value, "start"),
        end: number(value, "end"),
    })
}

fn position(value: Option<&Value>) -> TextPosition {
    TextPosition {
        line: value.map(|value| number(value, "line")).unwrap_or(0),
        character: value.map(|value| number(value, "character")).unwrap_or(0),
    }
}

fn range(value: Option<&Value>) -> TextRange {
    TextRange {
        start: position(value.and_then(|range| range.get("start"))),
        end: position(value.and_then(|range| range.get("end"))),
    }
}

fn empty_span() -> TextSpan {
    TextSpan {
        value: String::new(),
        start: 0,
        end: 0,
    }
}

fn origin(source: Option<&Value>) -> Option<AttachmentOrigin> {
    let source = source?;
    let excerpt = text_span(source.get("text")).unwrap_or_else(empty_span);
    match source.get("type").and_then(Value::as_str)? {
        "file" => Some(AttachmentOrigin::File(FileOrigin {
            path: text(source, "path"),
            excerpt,
        })),
        "symbol" => Some(AttachmentOrigin::Symbol(SymbolOrigin {
            path: text(source, "path"),
            range: range(source.get("range")),
            name: text(source, "name"),
            symbol_kind: number(source, "kind"),
            excerpt,
        })),
        "resource" => Some(AttachmentOrigin::McpResource(McpResourceOrigin {
            server_name: text(source, "clientName"),
            uri: text(source, "uri"),
            excerpt,
        })),
        _ => None,
    }
}

pub(crate) fn attachment(part: &Value) -> AttachmentBlock {
    let head = header(part);
    AttachmentBlock {
        id: head.id,
        session_id: head.session_id,
        message_id: head.message_id,
        order: head.order,
        media_type: text(part, "mime"),
        file_name: opt_text(part, "filename"),
        url: text(part, "url"),
        origin: origin(part.get("source")),
    }
}

fn tool_attachments(state: &Value) -> Option<Vec<ToolAttachment>> {
    let items = state.get("attachments")?.as_array()?;
    Some(
        items
            .iter()
            .map(|item| ToolAttachment::Attachment(attachment(item)))
            .collect(),
    )
}

fn failed(
    state: &Value,
    input: JsonObject,
    started_at: Timestamp,
    ended_at: Timestamp,
) -> ToolCallFailed {
    let failure = typed(state, "failure").unwrap_or(ToolFailure::Error);
    let refusal_source: Option<RefusalSource> = typed(state, "refusalSource");
    let refused_by_rule = matches!(
        failure,
        ToolFailure::PermissionDenied | ToolFailure::PolicyDenied
    );
    let error_message = if refused_by_rule && refusal_source.is_none() {
        String::from(crate::tool_refusal::organisation_refusal_text())
    } else {
        opt_text(state, "reason")
            .unwrap_or_else(|| crate::tool_refusal::without_model_directives(&text(state, "error")))
    };
    ToolCallFailed {
        input,
        error_message,
        failure,
        feedback: opt_text(state, "feedback"),
        refusal_source,
        refusal_class: typed(state, "refusalClass"),
        policy_detail: opt_text(state, "policyDetail"),
        metadata: typed(state, "metadata"),
        started_at,
        ended_at,
    }
}

fn progress(state: &Value) -> ToolCallProgress {
    let input = object(state, "input");
    let started_at = time(state, "start").unwrap_or_default();
    let ended_at = time(state, "end").unwrap_or(started_at);
    match state.get("status").and_then(Value::as_str) {
        Some("running") => ToolCallProgress::Running(ToolCallRunning {
            input,
            title: opt_text(state, "title"),
            started_at,
        }),
        Some("completed") => ToolCallProgress::Succeeded(ToolCallSucceeded {
            input,
            output: text(state, "output"),
            title: text(state, "title"),
            metadata: typed(state, "metadata"),
            started_at,
            ended_at,
            compacted_at: time(state, "compacted"),
            attachments: tool_attachments(state),
        }),
        Some("error") => ToolCallProgress::Failed(failed(state, input, started_at, ended_at)),
        _ => ToolCallProgress::Queued(ToolCallQueued {
            input,
            raw_input: text(state, "raw"),
        }),
    }
}

fn executor(part: &Value) -> ToolExecutor {
    if crate::gateway_tool_parts::is_gateway_run(part) {
        ToolExecutor::Gateway
    } else {
        ToolExecutor::Engine
    }
}

fn model(part: &Value) -> Option<ModelRef> {
    let model = part.get("model")?;
    Some(ModelRef {
        provider_id: text(model, "providerId"),
        model_id: text(model, "modelId"),
    })
}

fn retry_error(part: &Value) -> ellmgate_engine_api::message::TurnError {
    let error = part.get("error").cloned().unwrap_or(Value::Null);
    crate::api_v1::turn_error::from_internal(&error)
}

fn unsupported(head: Header, source_type: &str) -> MessageBlock {
    MessageBlock::Unsupported(UnsupportedBlock {
        id: head.id,
        session_id: head.session_id,
        message_id: head.message_id,
        order: head.order,
        source_type: source_type.to_string(),
    })
}

pub(crate) fn block(part: &Value) -> MessageBlock {
    let kind = part.get("type").and_then(Value::as_str).unwrap_or_default();
    let head = header(part);
    let Header {
        id,
        session_id,
        message_id,
        order,
    } = header(part);
    match kind {
        "text" => MessageBlock::Text(TextBlock {
            id,
            session_id,
            message_id,
            order,
            text: text(part, "text"),
            synthetic: opt_bool(part, "synthetic"),
            ignored: opt_bool(part, "ignored"),
            started_at: time(part, "start"),
            ended_at: time(part, "end"),
        }),
        "reasoning" => MessageBlock::Reasoning(ReasoningBlock {
            id,
            session_id,
            message_id,
            order,
            text: text(part, "text"),
            started_at: time(part, "start").unwrap_or_default(),
            ended_at: time(part, "end"),
        }),
        "file" => MessageBlock::Attachment(attachment(part)),
        "tool" => MessageBlock::ToolCall(ToolCallBlock {
            id,
            session_id,
            message_id,
            order,
            call_id: text(part, "callId"),
            tool_name: text(part, "tool"),
            executor: executor(part),
            progress: progress(part.get("state").unwrap_or(&Value::Null)),
        }),
        "step-start" => MessageBlock::StepStarted(StepStartedBlock {
            id,
            session_id,
            message_id,
            order,
            snapshot_ref: opt_text(part, "snapshot"),
        }),
        "step-finish" => MessageBlock::StepFinished(StepFinishedBlock {
            id,
            session_id,
            message_id,
            order,
            finish_reason: ellmgate_engine_api::block::FinishReason::from_reported(&text(
                part, "reason",
            )),
            snapshot_ref: opt_text(part, "snapshot"),
            cost: float(part, "cost"),
            usage: token_usage(part.get("tokens")),
        }),
        "snapshot" => MessageBlock::WorkspaceSnapshot(WorkspaceSnapshotBlock {
            id,
            session_id,
            message_id,
            order,
            snapshot_ref: text(part, "snapshot"),
        }),
        "patch" => MessageBlock::FileChanges(FileChangesBlock {
            id,
            session_id,
            message_id,
            order,
            snapshot_ref: text(part, "hash"),
            paths: strings(part, "files"),
        }),
        "agent" => MessageBlock::AgentMention(AgentMentionBlock {
            id,
            session_id,
            message_id,
            order,
            agent_name: text(part, "name"),
            mention: text_span(part.get("source")),
        }),
        "subtask" => MessageBlock::Delegation(DelegationBlock {
            id,
            session_id,
            message_id,
            order,
            prompt: text(part, "prompt"),
            description: text(part, "description"),
            agent_name: text(part, "agent"),
            model: model(part),
            command_name: opt_text(part, "command"),
        }),
        "retry" => MessageBlock::RetryAttempt(RetryAttemptBlock {
            id,
            session_id,
            message_id,
            order,
            attempt: opt_number(part, "attempt").unwrap_or(0),
            error: retry_error(part),
            created_at: time(part, "created").unwrap_or_default(),
        }),
        "compaction" => MessageBlock::ContextCompaction(ContextCompactionBlock {
            id,
            session_id,
            message_id,
            order,
            automatic: opt_bool(part, "auto").unwrap_or(false),
        }),
        other => unsupported(head, other),
    }
}

pub(crate) fn blocks(parts: &[Value]) -> Vec<MessageBlock> {
    parts.iter().map(block).collect()
}
