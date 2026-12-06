use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::block::MessageBlock;
use ellmgate_engine_api::message::{
    PromptMessage, PromptRole, PromptSummary, ReplyMessage, ReplyRole, SessionMessage,
    WorkingDirectory,
};
use serde_json::Value;

use super::fields::{float, opt_bool, opt_text, order, text, time};
use super::session::file_changes;
use super::usage::token_usage;

fn model(info: &Value) -> ModelRef {
    let model = info.get("model").unwrap_or(&Value::Null);
    ModelRef {
        provider_id: text(model, "providerId"),
        model_id: text(model, "modelId"),
    }
}

fn prompt_summary(info: &Value) -> Option<PromptSummary> {
    let summary = info.get("summary").filter(|value| value.is_object())?;
    Some(PromptSummary {
        title: opt_text(summary, "title"),
        body: opt_text(summary, "body"),
        changes: file_changes(summary.get("diffs")),
    })
}

fn working_directory(info: &Value) -> WorkingDirectory {
    let path = info.get("path").unwrap_or(&Value::Null);
    WorkingDirectory {
        cwd: text(path, "cwd"),
        root: text(path, "root"),
    }
}

fn prompt(info: &Value, blocks: Option<Vec<MessageBlock>>) -> PromptMessage {
    PromptMessage {
        id: text(info, "id"),
        role: PromptRole::User,
        session_id: text(info, "sessionId"),
        order: order(info),
        created_at: time(info, "created").unwrap_or_default(),
        agent: text(info, "agent"),
        model: model(info),
        system_prompt: opt_text(info, "system"),
        variant: opt_text(info, "variant"),
        summary: prompt_summary(info),
        blocks,
    }
}

fn reply(info: &Value, blocks: Option<Vec<MessageBlock>>) -> ReplyMessage {
    ReplyMessage {
        id: text(info, "id"),
        role: ReplyRole::Assistant,
        session_id: text(info, "sessionId"),
        order: order(info),
        created_at: time(info, "created").unwrap_or_default(),
        completed_at: time(info, "completed"),
        parent_id: text(info, "parentId"),
        provider_id: text(info, "providerId"),
        model_id: text(info, "modelId"),
        mode: text(info, "mode"),
        agent: text(info, "agent"),
        working_directory: working_directory(info),
        is_summary: opt_bool(info, "summary"),
        cost: float(info, "cost"),
        usage: token_usage(info.get("tokens")),
        variant: opt_text(info, "variant"),
        finish_reason: opt_text(info, "finish")
            .as_deref()
            .map(ellmgate_engine_api::block::FinishReason::from_reported),
        error: info
            .get("error")
            .filter(|error| error.is_object())
            .map(crate::api_v1::turn_error::from_internal),
        blocks,
    }
}

pub(crate) fn message(info: &Value, blocks: Option<Vec<MessageBlock>>) -> SessionMessage {
    match info.get("role").and_then(Value::as_str) {
        Some("assistant") => SessionMessage::Assistant(Box::new(reply(info, blocks))),
        _ => SessionMessage::User(Box::new(prompt(info, blocks))),
    }
}

pub(crate) fn with_blocks(entry: &Value) -> SessionMessage {
    let info = entry.get("info").unwrap_or(entry);
    let parts = entry
        .get("parts")
        .and_then(Value::as_array)
        .map(|parts| super::block::blocks(parts))
        .unwrap_or_default();
    message(info, Some(parts))
}
