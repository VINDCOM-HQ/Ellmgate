use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::request_fields::{
    FieldPolicy, INVALID_VALUE, ImageRef, MISSING_PARAMETER, UNSUPPORTED_VALUE, check_fields,
    check_image_detail, function_tool, image_reference, is_auto, is_empty_object, is_false,
    is_medium, is_one, is_text_only, is_true, join, object, present, push_line, refuse,
    required_str,
};
use super::{OpenAiBodyBase, OpenAiChatWireOpts, openai_body, openai_session_id};
use crate::error::Result;
use crate::providers::{ReasoningEffort, ToolCall, ToolDefinition};
use crate::routes::chat::{ChatCompletionBody, ClientAttachment, ClientMessage};

const CHAT_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &[
        "model",
        "messages",
        "stream",
        "stream_options",
        "temperature",
        "top_p",
        "max_tokens",
        "max_completion_tokens",
        "stop",
        "tools",
        "tool_choice",
        "response_format",
        "reasoning_effort",
        "store",
        "presence_penalty",
        "frequency_penalty",
        "seed",
        "user",
        "safety_identifier",
    ],
    default_only: &[
        ("n", is_one),
        ("logprobs", is_false),
        ("parallel_tool_calls", is_true),
        ("logit_bias", is_empty_object),
        ("metadata", is_empty_object),
        ("modalities", is_text_only),
        ("service_tier", is_auto),
        ("verbosity", is_medium),
    ],
    unsupported: &[
        "top_logprobs",
        "functions",
        "function_call",
        "audio",
        "prediction",
        "web_search_options",
        "prompt_cache_key",
        "prompt_cache_retention",
        "prompt_cache_options",
        "moderation",
    ],
};

const MESSAGE_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &[
        "role",
        "content",
        "tool_calls",
        "tool_call_id",
        "reasoning_content",
    ],
    default_only: &[],
    unsupported: &["name", "refusal", "audio", "function_call"],
};

const STREAM_OPTION_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["include_usage"],
    default_only: &[("include_obfuscation", is_false)],
    unsupported: &[],
};

const MESSAGE_ROLES: [&str; 5] = ["system", "developer", "user", "assistant", "tool"];

#[derive(Deserialize)]
struct OpenAiScalars {
    model: String,
    #[serde(default)]
    temperature: Option<f32>,
    #[serde(default)]
    top_p: Option<f32>,
    #[serde(default)]
    max_tokens: Option<u32>,
    #[serde(default)]
    max_completion_tokens: Option<u32>,
    #[serde(default)]
    reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    store: Option<bool>,
    #[serde(default)]
    stop: Option<gateway_core::request_options::StopSequences>,
    #[serde(default)]
    presence_penalty: Option<f32>,
    #[serde(default)]
    frequency_penalty: Option<f32>,
    #[serde(default)]
    seed: Option<i64>,
    #[serde(default)]
    user: Option<String>,
    #[serde(default)]
    safety_identifier: Option<String>,
}

pub(super) fn parse_openai_chat(
    headers: &HeaderMap,
    raw: Value,
) -> Result<(ChatCompletionBody, OpenAiChatWireOpts)> {
    let obj = object(&raw, "body")?;
    check_fields(obj, &CHAT_FIELDS, "")?;
    required_str(obj, "model", "")?;
    let wire_opts = stream_opts(obj)?;
    let messages = parse_messages(present(obj, "messages"))?;
    let tools = present(obj, "tools").map(parse_tools).transpose()?;
    let tool_choice = present(obj, "tool_choice")
        .map(validate_tool_choice)
        .transpose()?;
    let response_format = present(obj, "response_format")
        .map(validate_response_format)
        .transpose()?;
    let scalars: OpenAiScalars = serde_json::from_value(Value::Object(
        obj.iter()
            .filter(|(key, value)| !value.is_null() && scalar_key(key))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    ))
    .map_err(|_| refuse(INVALID_VALUE, "body"))?;
    let session_id = openai_session_id(headers)?;
    let base = openai_body(OpenAiBodyBase {
        session_id,
        model: scalars.model,
        messages,
    });
    let body = ChatCompletionBody {
        temperature: scalars.temperature,
        max_tokens: scalars.max_completion_tokens.or(scalars.max_tokens),
        tools,
        tool_choice,
        top_p: scalars.top_p,
        store: scalars.store,
        reasoning_effort: scalars.reasoning_effort,
        response_format,
        stop: scalars.stop,
        presence_penalty: scalars.presence_penalty,
        frequency_penalty: scalars.frequency_penalty,
        seed: scalars.seed,
        wire_user: scalars.safety_identifier.or(scalars.user),
        ..base
    };
    Ok((body, wire_opts))
}

fn scalar_key(key: &str) -> bool {
    !matches!(
        key,
        "messages"
            | "tools"
            | "tool_choice"
            | "response_format"
            | "stream"
            | "stream_options"
            | "n"
            | "logprobs"
            | "parallel_tool_calls"
            | "logit_bias"
            | "metadata"
            | "modalities"
            | "service_tier"
            | "verbosity"
    )
}

fn stream_opts(obj: &Map<String, Value>) -> Result<OpenAiChatWireOpts> {
    let stream = match present(obj, "stream") {
        None => false,
        Some(value) => value
            .as_bool()
            .ok_or_else(|| refuse(INVALID_VALUE, "stream"))?,
    };
    let include_usage = match present(obj, "stream_options") {
        None => false,
        Some(options) => {
            let options = object(options, "stream_options")?;
            check_fields(options, &STREAM_OPTION_FIELDS, "stream_options")?;
            match present(options, "include_usage") {
                None => false,
                Some(value) => value
                    .as_bool()
                    .ok_or_else(|| refuse(INVALID_VALUE, "stream_options.include_usage"))?,
            }
        }
    };
    Ok(OpenAiChatWireOpts {
        stream,
        stream_include_usage: include_usage,
    })
}

fn parse_messages(raw: Option<&Value>) -> Result<Vec<ClientMessage>> {
    let items = raw
        .ok_or_else(|| refuse(MISSING_PARAMETER, "messages"))?
        .as_array()
        .ok_or_else(|| refuse(INVALID_VALUE, "messages"))?;
    items
        .iter()
        .enumerate()
        .map(|(index, item)| parse_message(item, &format!("messages[{index}]")))
        .collect()
}

pub(super) struct ParsedContent {
    pub text: Option<String>,
    pub attachments: Vec<ClientAttachment>,
    pub remote_image_urls: Vec<String>,
}

pub(super) enum ContentPart {
    Text(String),
    Image(ImageRef),
}

pub(super) fn assemble_content(parts: Vec<ContentPart>) -> ParsedContent {
    let text = parts
        .iter()
        .filter_map(|part| match part {
            ContentPart::Text(text) => Some(text.as_str()),
            ContentPart::Image(_) => None,
        })
        .fold(String::new(), |out, text| push_line(&out, text));
    let attachments = parts
        .iter()
        .filter_map(|part| match part {
            ContentPart::Image(ImageRef::Attachment(attachment)) => Some(attachment.clone()),
            _ => None,
        })
        .collect();
    let remote_image_urls = parts
        .iter()
        .filter_map(|part| match part {
            ContentPart::Image(ImageRef::Remote(url)) => Some(url.clone()),
            _ => None,
        })
        .collect();
    ParsedContent {
        text: Some(text).filter(|text| !text.is_empty()),
        attachments,
        remote_image_urls,
    }
}

fn check_tool_call_arguments(calls: &[ToolCall], prefix: &str) -> Result<()> {
    calls
        .iter()
        .enumerate()
        .find(|(_, call)| {
            !matches!(
                serde_json::from_str::<Value>(&call.function.arguments),
                Ok(Value::Object(_))
            )
        })
        .map_or(Ok(()), |(index, _)| {
            Err(refuse(
                INVALID_VALUE,
                join(prefix, &format!("tool_calls[{index}].function.arguments")),
            ))
        })
}

fn parse_message(item: &Value, prefix: &str) -> Result<ClientMessage> {
    let obj = object(item, prefix)?;
    check_fields(obj, &MESSAGE_FIELDS, prefix)?;
    let role = required_str(obj, "role", prefix)?;
    if !MESSAGE_ROLES.contains(&role) {
        return Err(refuse(UNSUPPORTED_VALUE, join(prefix, "role")));
    }
    let reasoning_content = present(obj, "reasoning_content")
        .map(|value| {
            if role != "assistant" {
                return Err(refuse(INVALID_VALUE, join(prefix, "reasoning_content")));
            }
            serde_json::from_value::<gateway_core::providers::ReasoningHistory>(value.clone())
                .map_err(|_| refuse(INVALID_VALUE, join(prefix, "reasoning_content")))
        })
        .transpose()?;
    let content = parse_content(present(obj, "content"), &join(prefix, "content"))?;
    let tool_calls = present(obj, "tool_calls")
        .map(|value| {
            serde_json::from_value::<Vec<ToolCall>>(value.clone())
                .map_err(|_| refuse(INVALID_VALUE, join(prefix, "tool_calls")))
        })
        .transpose()?;
    if let Some(calls) = &tool_calls {
        check_tool_call_arguments(calls, prefix)?;
    }
    let tool_call_id = present(obj, "tool_call_id")
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| refuse(INVALID_VALUE, join(prefix, "tool_call_id")))
        })
        .transpose()?;
    let role = if role == "developer" { "system" } else { role };
    Ok(ClientMessage {
        reasoning_content,
        role: role.to_string(),
        content: content.text,
        tool_calls,
        tool_call_id,
        attachments: content.attachments,
        remote_image_urls: content.remote_image_urls,
    })
}

fn parse_content(raw: Option<&Value>, prefix: &str) -> Result<ParsedContent> {
    match raw {
        None => Ok(assemble_content(Vec::new())),
        Some(Value::String(text)) => Ok(ParsedContent {
            text: Some(text.clone()),
            attachments: Vec::new(),
            remote_image_urls: Vec::new(),
        }),
        Some(Value::Array(parts)) => parts
            .iter()
            .enumerate()
            .map(|(index, part)| parse_part(part, &format!("{prefix}[{index}]")))
            .collect::<Result<Vec<_>>>()
            .map(assemble_content),
        Some(_) => Err(refuse(INVALID_VALUE, prefix)),
    }
}

fn parse_part(part: &Value, prefix: &str) -> Result<ContentPart> {
    let obj = object(part, prefix)?;
    match obj.get("type").and_then(Value::as_str) {
        Some("text") => Ok(ContentPart::Text(
            required_str(obj, "text", prefix)?.to_string(),
        )),
        Some("image_url") => {
            let image_prefix = join(prefix, "image_url");
            let image = object(
                present(obj, "image_url")
                    .ok_or_else(|| refuse(MISSING_PARAMETER, &image_prefix))?,
                &image_prefix,
            )?;
            check_image_detail(image, &image_prefix)?;
            let url = required_str(image, "url", &image_prefix)?;
            image_reference(url, &join(&image_prefix, "url")).map(ContentPart::Image)
        }
        _ => Err(refuse(UNSUPPORTED_VALUE, join(prefix, "type"))),
    }
}

fn parse_tools(raw: &Value) -> Result<Vec<ToolDefinition>> {
    let items = raw
        .as_array()
        .ok_or_else(|| refuse(INVALID_VALUE, "tools"))?;
    items
        .iter()
        .enumerate()
        .map(|(index, tool)| {
            let prefix = format!("tools[{index}]");
            let obj = object(tool, &prefix)?;
            if obj.get("type").and_then(Value::as_str) != Some("function") {
                return Err(refuse(UNSUPPORTED_VALUE, join(&prefix, "type")));
            }
            if let Some(key) = obj
                .keys()
                .find(|key| !matches!(key.as_str(), "type" | "function"))
            {
                return Err(refuse(
                    super::request_fields::UNKNOWN_PARAMETER,
                    join(&prefix, key),
                ));
            }
            let function_prefix = join(&prefix, "function");
            let function = object(
                present(obj, "function")
                    .ok_or_else(|| refuse(MISSING_PARAMETER, &function_prefix))?,
                &function_prefix,
            )?;
            function_tool(function, &function_prefix, &[])
        })
        .collect()
}

fn validate_tool_choice(value: &Value) -> Result<gateway_core::request_options::ToolChoice> {
    serde_json::from_value(value.clone()).map_err(|_| refuse(UNSUPPORTED_VALUE, "tool_choice"))
}

fn validate_response_format(fmt: &Value) -> Result<gateway_core::request_options::ResponseFormat> {
    serde_json::from_value(fmt.clone()).map_err(|_| refuse(UNSUPPORTED_VALUE, "response_format"))
}
