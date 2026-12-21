use std::sync::Arc;

use crate::routes::sse_frame::Event;
use serde_json::{Value, json};
use uuid::Uuid;

use super::*;
use crate::providers::{ToolCall, ToolCallFunction};

fn usage() -> WireUsage {
    WireUsage {
        prompt_tokens: 10,
        completion_tokens: 5,
        cached_tokens: 4,
        reasoning_tokens: 2,
    }
}

fn call(id: &str, name: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        r#type: "function".into(),
        function: ToolCallFunction {
            name: name.into(),
            arguments: "{}".into(),
        },
    }
}

fn data_json(event: &Event) -> Value {
    let wire = format!("{event:?}");
    let start = wire.find("data: ").expect("data line") + "data: ".len();
    let rest = &wire[start..];
    let end = rest.find("\\n").unwrap_or(rest.len());
    let raw = rest[..end].replace("\\\"", "\"").replace("\\\\", "\\");
    serde_json::from_str(&raw).unwrap_or_else(|error| panic!("{error}: {raw}"))
}

fn responses_meta() -> ResponsesSseMeta {
    ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        "openai/gpt-4o".into(),
        Arc::new(ResponsesEcho::default()),
    )
}

fn json_of(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("encode")
}

fn terminal_json(meta: &OpenAiChunkMeta, finish_reason: &str, usage: &WireUsage) -> Vec<Value> {
    openai_terminal_frames(meta, finish_reason, usage)
        .into_iter()
        .map(|frame| match frame {
            OpenAiStreamFrame::Chunk(chunk) => json_of(chunk),
            OpenAiStreamFrame::Done => Value::String(OPENAI_DONE_MARKER.to_string()),
        })
        .collect()
}

#[test]
fn the_usage_chunk_has_empty_choices_and_detail_fields() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into()).including_usage(true);
    let chunk = json_of(openai_usage_chunk(&meta, &usage()));
    assert_eq!(chunk["choices"], json!([]));
    assert_eq!(chunk["usage"]["prompt_tokens"], 10);
    assert_eq!(chunk["usage"]["completion_tokens"], 5);
    assert_eq!(chunk["usage"]["total_tokens"], 15);
    assert_eq!(chunk["usage"]["prompt_tokens_details"]["cached_tokens"], 4);
    assert_eq!(
        chunk["usage"]["completion_tokens_details"]["reasoning_tokens"],
        2
    );
}

#[test]
fn other_chunks_carry_a_null_usage_only_when_usage_was_requested() {
    let with_usage = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into()).including_usage(true);
    let chunk = json_of(openai_content_chunk(&with_usage, "hi"));
    assert!(chunk.get("usage").is_some_and(Value::is_null));
    let without = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into());
    assert!(
        json_of(openai_content_chunk(&without, "hi"))
            .get("usage")
            .is_none()
    );
}

#[test]
fn the_stream_terminal_is_finish_then_usage_then_done() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into()).including_usage(true);
    let frames = terminal_json(&meta, "stop", &usage());
    assert_eq!(frames.len(), 3);
    assert_eq!(frames[0]["choices"][0]["finish_reason"], "stop");
    assert_eq!(frames[1]["choices"], json!([]));
    assert_eq!(frames[1]["usage"]["total_tokens"], 15);
    assert_eq!(frames[2], json!("[DONE]"));
}

#[test]
fn without_include_usage_the_terminal_has_no_usage_chunk() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into());
    let frames = terminal_json(&meta, "length", &usage());
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0]["choices"][0]["finish_reason"], "length");
    assert_eq!(frames[1], json!("[DONE]"));
}

#[test]
fn the_chat_completion_object_carries_the_specification_nullables() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let json = json_of(openai_chat_completion(
        &meta,
        "hello",
        None,
        &[],
        &usage(),
        "stop",
    ));
    let choice = &json["choices"][0];
    assert!(choice.get("logprobs").is_some_and(Value::is_null));
    assert!(choice["message"].get("refusal").is_some_and(Value::is_null));
    assert_eq!(json["usage"]["prompt_tokens_details"]["cached_tokens"], 4);
    assert_eq!(
        json["usage"]["completion_tokens_details"]["reasoning_tokens"],
        2
    );
}

#[test]
fn the_model_object_has_exactly_the_specification_fields() {
    let json = json_of(openai_model_object("openai", "gpt-4o"));
    let keys = json
        .as_object()
        .map(|o| o.keys().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    assert_eq!(keys, ["created", "id", "object", "owned_by"]);
    let list = json_of(openai_models_list(&[crate::admin::ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }]));
    assert!(list["data"][0].get("permission").is_none());
}

#[test]
fn a_buffered_response_lists_function_calls_in_its_output() {
    let meta = responses_meta();
    let json = serde_json::to_value(openai_responses_json(
        &meta,
        "Checking.",
        &[call("call_1", "get_weather")],
        "tool_calls",
        &usage(),
    ))
    .expect("response object");
    assert_eq!(json["status"], "completed");
    assert_eq!(json["output"][0]["type"], "message");
    assert_eq!(json["output"][0]["content"][0]["text"], "Checking.");
    assert_eq!(json["output"][1]["type"], "function_call");
    assert_eq!(json["output"][1]["call_id"], "call_1");
    assert_eq!(json["output"][1]["name"], "get_weather");
    assert_eq!(json["output"][1]["arguments"], "{}");
    assert_eq!(json["output"][1]["status"], "completed");
    assert!(json.get("output_text").is_none());
}

#[test]
fn a_buffered_tool_only_response_has_no_empty_message() {
    let json = serde_json::to_value(openai_responses_json(
        &responses_meta(),
        "",
        &[call("call_1", "f")],
        "tool_calls",
        &usage(),
    ))
    .expect("response object");
    assert_eq!(json["output"].as_array().map(Vec::len), Some(1));
    assert_eq!(json["output"][0]["type"], "function_call");
}

#[test]
fn a_length_cut_response_is_incomplete() {
    let json = serde_json::to_value(openai_responses_json(
        &responses_meta(),
        "partial",
        &[],
        "length",
        &usage(),
    ))
    .expect("response object");
    assert_eq!(json["status"], "incomplete");
    assert_eq!(json["incomplete_details"]["reason"], "max_output_tokens");
    assert!(json["completed_at"].is_null());
    assert_eq!(json["output"][0]["status"], "incomplete");
}

#[test]
fn the_response_object_carries_every_required_specification_field() {
    let json = serde_json::to_value(openai_responses_json(
        &responses_meta(),
        "hi",
        &[],
        "stop",
        &usage(),
    ))
    .expect("response object");
    for field in [
        "id",
        "object",
        "created_at",
        "completed_at",
        "status",
        "error",
        "incomplete_details",
        "instructions",
        "max_output_tokens",
        "metadata",
        "model",
        "output",
        "parallel_tool_calls",
        "previous_response_id",
        "reasoning",
        "store",
        "temperature",
        "text",
        "tool_choice",
        "tools",
        "top_p",
        "truncation",
        "usage",
        "user",
    ] {
        assert!(json.get(field).is_some(), "missing {field}");
    }
    assert_eq!(json["parallel_tool_calls"], true);
    assert_eq!(json["store"], false);
    assert_eq!(json["truncation"], "disabled");
    assert_eq!(json["tool_choice"], "auto");
    assert_eq!(json["text"]["format"]["type"], "text");
    assert_eq!(json["usage"]["input_tokens"], 10);
    assert_eq!(json["usage"]["input_tokens_details"]["cached_tokens"], 4);
    assert_eq!(
        json["usage"]["output_tokens_details"]["reasoning_tokens"],
        2
    );
    assert_eq!(json["usage"]["total_tokens"], 15);
}

#[test]
fn every_responses_stream_event_carries_a_rising_sequence_number() {
    let meta = responses_meta();
    let events = [
        responses_sse_created(&meta),
        responses_sse_in_progress(&meta),
        responses_sse_text_delta(&meta, "msg_1", 0, "hi"),
        responses_sse_error(&meta, "server_error", "boom"),
        responses_sse_failed(&meta, "server_error", "boom"),
    ];
    let numbers = events
        .iter()
        .map(|event| data_json(event)["sequence_number"].as_u64())
        .collect::<Vec<_>>();
    assert_eq!(numbers, [Some(0), Some(1), Some(2), Some(3), Some(4)]);
}

#[test]
fn a_failed_response_carries_the_full_object_and_its_error() {
    let meta = responses_meta();
    let failed = data_json(&responses_sse_failed(&meta, "server_error", "boom"));
    assert_eq!(failed["type"], "response.failed");
    assert_eq!(failed["response"]["status"], "failed");
    assert_eq!(failed["response"]["error"]["code"], "server_error");
    assert_eq!(failed["response"]["error"]["message"], "boom");
    assert!(failed["response"].get("tools").is_some());
    let error = data_json(&responses_sse_error(&meta, "server_error", "boom"));
    assert_eq!(error["type"], "error");
    assert!(error.get("param").is_some_and(Value::is_null));
}

#[test]
fn the_embedding_list_carries_float_or_base64_vectors_and_the_specification_usage() {
    let embeddings = [crate::providers::Embedding {
        index: 0,
        vector: vec![0.5, -1.0],
    }];
    let floats = json_of(EmbeddingList::of(
        &embeddings,
        "text-embedding-3-small",
        7,
        false,
    ));
    assert_eq!(
        floats,
        json!({
            "object": "list",
            "data": [{ "object": "embedding", "index": 0, "embedding": [0.5, -1.0] }],
            "model": "text-embedding-3-small",
            "usage": { "prompt_tokens": 7, "total_tokens": 7 }
        })
    );
    let encoded = json_of(EmbeddingList::of(&embeddings, "m", 7, true));
    assert_eq!(
        encoded["data"][0]["embedding"],
        json!(floats_to_base64_embedding(&[0.5, -1.0]))
    );
}

#[test]
fn a_tool_call_delta_names_only_the_parts_it_carries() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into());
    let first = json_of(openai_tool_call_delta_chunk(
        &meta,
        1,
        Some("call_1"),
        Some("f"),
        None,
    ));
    assert_eq!(
        first["choices"][0]["delta"]["tool_calls"][0],
        json!({ "index": 1, "id": "call_1", "type": "function", "function": { "name": "f" } })
    );
    let later = json_of(openai_tool_call_delta_chunk(
        &meta,
        1,
        None,
        None,
        Some("{\"a\""),
    ));
    assert_eq!(
        later["choices"][0]["delta"]["tool_calls"][0],
        json!({ "index": 1, "function": { "arguments": "{\"a\"" } })
    );
    let bare = json_of(openai_tool_call_delta_chunk(&meta, 2, None, None, None));
    assert_eq!(
        bare["choices"][0]["delta"]["tool_calls"][0],
        json!({ "index": 2 })
    );
    let finish = json_of(openai_finish_chunk(&meta, "stop"));
    assert_eq!(finish["choices"][0]["delta"], json!({}));
}
