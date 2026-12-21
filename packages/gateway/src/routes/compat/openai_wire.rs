use crate::routes::sse_frame::Event;
use base64::Engine;
use serde::Serialize;

use super::openai_objects::{
    ChatCompletion, ChatCompletionChunk, ChunkChoice, ChunkDelta, CompletionChoice,
    CompletionMessage, FunctionDelta, OpenAiModel, OpenAiModelList, OpenAiStreamFrame, SpecNull,
    ToolCallDelta,
};
use super::{OpenAiChunkMeta, WireUsage};
use crate::providers::ToolCall;

pub const OPENAI_DONE_MARKER: &str = "[DONE]";

const CHUNK_OBJECT: &str = "chat.completion.chunk";
const ASSISTANT: &str = "assistant";
const FUNCTION: &str = "function";
const FRAME_UNENCODABLE: &str = r#"{"error":{"message":"The stream frame could not be encoded.","type":"server_error","param":null,"code":null}}"#;

pub fn openai_models_list(models: &[crate::admin::ModelInfo]) -> OpenAiModelList {
    OpenAiModelList {
        object: "list",
        data: models
            .iter()
            .map(|m| openai_model_object(&m.provider_id, &m.model_id))
            .collect(),
    }
}

pub fn openai_model_object(provider_id: &str, model_id: &str) -> OpenAiModel {
    OpenAiModel {
        id: format!("{provider_id}/{model_id}"),
        object: "model",
        created: 0,
        owned_by: provider_id.to_string(),
    }
}

fn completion_id(meta: &OpenAiChunkMeta) -> String {
    format!("chatcmpl-{}", meta.request_id)
}

fn delta_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    delta: ChunkDelta<'a>,
    finish_reason: Option<&'a str>,
) -> ChatCompletionChunk<'a> {
    ChatCompletionChunk {
        id: completion_id(meta),
        object: CHUNK_OBJECT,
        created: meta.created,
        model: &meta.model,
        choices: vec![ChunkChoice {
            index: 0,
            delta,
            logprobs: SpecNull,
            finish_reason,
        }],
        usage: meta.include_usage.then_some(None),
    }
}

pub(crate) fn sse_frame(frame: &impl Serialize) -> Event {
    let data = serde_json::to_string(frame).unwrap_or_else(|_| FRAME_UNENCODABLE.to_string());
    Event::data(data)
}

fn frame_event(frame: &OpenAiStreamFrame<'_>) -> Event {
    match frame {
        OpenAiStreamFrame::Chunk(chunk) => sse_frame(chunk),
        OpenAiStreamFrame::Done => Event::data(OPENAI_DONE_MARKER),
    }
}

pub fn openai_sse_delta(meta: &OpenAiChunkMeta, content: &str) -> Event {
    sse_frame(&openai_content_chunk(meta, content))
}

pub fn openai_sse_role_assistant(meta: &OpenAiChunkMeta) -> Event {
    sse_frame(&openai_role_chunk(meta))
}

pub fn openai_role_chunk(meta: &OpenAiChunkMeta) -> ChatCompletionChunk<'_> {
    delta_chunk(
        meta,
        ChunkDelta {
            role: Some(ASSISTANT),
            ..ChunkDelta::default()
        },
        None,
    )
}

pub fn openai_content_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    content: &'a str,
) -> ChatCompletionChunk<'a> {
    delta_chunk(
        meta,
        ChunkDelta {
            content: Some(content),
            ..ChunkDelta::default()
        },
        None,
    )
}

pub fn openai_sse_tool_call(
    meta: &OpenAiChunkMeta,
    tool_index: u32,
    id: &str,
    name: &str,
    arguments: &str,
) -> Event {
    sse_frame(&openai_tool_call_chunk(
        meta, tool_index, id, name, arguments,
    ))
}

pub fn openai_tool_call_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    tool_index: u32,
    id: &'a str,
    name: &'a str,
    arguments: &'a str,
) -> ChatCompletionChunk<'a> {
    openai_tool_call_delta_chunk(meta, tool_index, Some(id), Some(name), Some(arguments))
}

pub fn openai_tool_call_delta_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    tool_index: u32,
    id: Option<&'a str>,
    name: Option<&'a str>,
    arguments_delta: Option<&'a str>,
) -> ChatCompletionChunk<'a> {
    delta_chunk(
        meta,
        ChunkDelta {
            tool_calls: Some([ToolCallDelta {
                index: tool_index,
                id,
                kind: id.map(|_| FUNCTION),
                function: FunctionDelta {
                    name,
                    arguments: arguments_delta,
                },
            }]),
            ..ChunkDelta::default()
        },
        None,
    )
}

pub fn openai_sse_tool_call_delta(
    meta: &OpenAiChunkMeta,
    tool_index: u32,
    id: Option<&str>,
    name: Option<&str>,
    arguments_delta: Option<&str>,
) -> Event {
    sse_frame(&openai_tool_call_delta_chunk(
        meta,
        tool_index,
        id,
        name,
        arguments_delta,
    ))
}

pub fn openai_reasoning_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    reasoning: &'a str,
) -> ChatCompletionChunk<'a> {
    delta_chunk(
        meta,
        ChunkDelta {
            reasoning_content: Some(reasoning),
            ..ChunkDelta::default()
        },
        None,
    )
}

pub fn openai_sse_reasoning_delta(meta: &OpenAiChunkMeta, reasoning: &str) -> Event {
    sse_frame(&openai_reasoning_chunk(meta, reasoning))
}

pub fn openai_usage_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    usage: &WireUsage,
) -> ChatCompletionChunk<'a> {
    ChatCompletionChunk {
        id: completion_id(meta),
        object: CHUNK_OBJECT,
        created: meta.created,
        model: &meta.model,
        choices: Vec::new(),
        usage: Some(Some(usage.chat_usage())),
    }
}

pub fn openai_finish_chunk<'a>(
    meta: &'a OpenAiChunkMeta,
    finish_reason: &'a str,
) -> ChatCompletionChunk<'a> {
    delta_chunk(meta, ChunkDelta::default(), Some(finish_reason))
}

pub fn openai_terminal_frames<'a>(
    meta: &'a OpenAiChunkMeta,
    finish_reason: &'a str,
    usage: &WireUsage,
) -> Vec<OpenAiStreamFrame<'a>> {
    let usage_frame = meta
        .include_usage
        .then(|| OpenAiStreamFrame::Chunk(openai_usage_chunk(meta, usage)));
    [Some(OpenAiStreamFrame::Chunk(openai_finish_chunk(
        meta,
        finish_reason,
    )))]
    .into_iter()
    .chain([usage_frame])
    .flatten()
    .chain([OpenAiStreamFrame::Done])
    .collect()
}

pub fn openai_terminal_events(
    meta: &OpenAiChunkMeta,
    finish_reason: &str,
    usage: &WireUsage,
) -> Vec<Event> {
    openai_terminal_frames(meta, finish_reason, usage)
        .iter()
        .map(frame_event)
        .collect()
}

pub fn openai_stream_error(error_body: &gateway_core::error::OpenAiErrorEnvelope) -> Event {
    Event::data(serde_json::to_string(error_body).unwrap_or_default())
}

pub fn openai_chat_completion<'a>(
    meta: &'a OpenAiChunkMeta,
    text: &'a str,
    reasoning: Option<&'a str>,
    tool_calls: &'a [ToolCall],
    usage: &WireUsage,
    finish_reason: &'a str,
) -> ChatCompletion<'a> {
    let content = (tool_calls.is_empty() || !text.is_empty()).then_some(text);
    ChatCompletion {
        id: completion_id(meta),
        object: "chat.completion",
        created: meta.created,
        model: &meta.model,
        choices: [CompletionChoice {
            index: 0,
            message: CompletionMessage {
                reasoning_content: reasoning,
                role: ASSISTANT,
                content,
                refusal: SpecNull,
                tool_calls,
            },
            logprobs: SpecNull,
            finish_reason,
        }],
        usage: usage.chat_usage(),
    }
}

pub fn floats_to_base64_embedding(vector: &[f32]) -> String {
    let bytes: Vec<u8> = vector.iter().flat_map(|f| f.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}
