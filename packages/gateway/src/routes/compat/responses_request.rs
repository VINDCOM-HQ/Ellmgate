use axum::http::HeaderMap;
use serde_json::{Map, Value};

use super::chat_request::{ContentPart, assemble_content};
use super::request_fields::{
    FieldPolicy, INVALID_VALUE, MISSING_PARAMETER, UNKNOWN_PARAMETER, UNSUPPORTED_VALUE,
    check_fields, check_image_detail, function_tool, image_reference, is_auto, is_disabled,
    is_empty_array, is_empty_object, is_false, is_medium, is_true, join, object, optional_str,
    present, refuse, required_str, tool_choice_mode,
};
use super::{
    OpenAiBodyBase, ResponsesEcho, ResponsesWireOpts, TextConfig, ToolChoiceEcho, ToolEcho,
    openai_body, openai_session_id,
};
use crate::error::Result;
use crate::providers::{ReasoningEffort, ToolCall, ToolCallFunction, ToolDefinition};
use crate::routes::chat::{ChatCompletionBody, ClientMessage};

const RESPONSES_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &[
        "model",
        "input",
        "instructions",
        "temperature",
        "top_p",
        "max_output_tokens",
        "stream",
        "tools",
        "tool_choice",
        "text",
        "reasoning",
        "user",
        "safety_identifier",
    ],
    default_only: &[
        ("store", is_false),
        ("parallel_tool_calls", is_true),
        ("truncation", is_disabled),
        ("include", is_empty_array),
        ("metadata", is_empty_object),
        ("background", is_false),
        ("service_tier", is_auto),
        ("stream_options", is_unobfuscated),
    ],
    unsupported: &[
        "previous_response_id",
        "conversation",
        "prompt",
        "prompt_cache_key",
        "prompt_cache_retention",
        "prompt_cache_options",
        "max_tool_calls",
        "top_logprobs",
        "image",
        "moderation",
        "context_management",
        "access_programs",
    ],
};

const MESSAGE_ITEM_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["type", "role", "content", "id", "status"],
    default_only: &[],
    unsupported: &[],
};

const FUNCTION_CALL_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["type", "call_id", "name", "arguments", "id", "status"],
    default_only: &[],
    unsupported: &[],
};

const FUNCTION_OUTPUT_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["type", "call_id", "output", "id", "status"],
    default_only: &[],
    unsupported: &[],
};

const TEXT_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["format"],
    default_only: &[("verbosity", is_medium)],
    unsupported: &[],
};

const JSON_OBJECT_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["type"],
    default_only: &[],
    unsupported: &[],
};

const JSON_SCHEMA_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["type", "name", "schema", "description", "strict"],
    default_only: &[],
    unsupported: &[],
};

const REASONING_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["effort"],
    default_only: &[],
    unsupported: &["summary", "generate_summary"],
};

fn is_unobfuscated(value: &Value) -> bool {
    value.as_object().is_some_and(|options| {
        options
            .iter()
            .all(|(key, value)| key == "include_obfuscation" && is_false(value))
    })
}

pub fn parse_responses_body(
    headers: &HeaderMap,
    raw: Value,
) -> Result<(ChatCompletionBody, ResponsesWireOpts)> {
    let obj = object(&raw, "body")?;
    check_fields(obj, &RESPONSES_FIELDS, "")?;
    let model = required_str(obj, "model", "")?;
    let input = present(obj, "input").ok_or_else(|| refuse(MISSING_PARAMETER, "input"))?;
    let parsed = parse_input(input)?;
    let instructions = optional_str(obj, "instructions", "")?.map(str::to_string);
    let (tools, tools_echo) = match present(obj, "tools") {
        None => (None, Vec::new()),
        Some(raw_tools) => {
            let (tools, echo) = parse_tools(raw_tools)?;
            (Some(tools), echo)
        }
    };
    let tool_choice = present(obj, "tool_choice")
        .map(map_tool_choice)
        .transpose()?;
    let response_format = parse_text(present(obj, "text"))?;
    let reasoning_effort = parse_reasoning(present(obj, "reasoning"))?;
    let temperature = number(obj, "temperature")?;
    let top_p = number(obj, "top_p")?;
    let max_output_tokens = present(obj, "max_output_tokens")
        .map(|value| {
            value
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| refuse(INVALID_VALUE, "max_output_tokens"))
        })
        .transpose()?;
    let stream = match present(obj, "stream") {
        None => false,
        Some(value) => value
            .as_bool()
            .ok_or_else(|| refuse(INVALID_VALUE, "stream"))?,
    };
    let user = optional_str(obj, "user", "")?.map(str::to_string);
    let safety_identifier = optional_str(obj, "safety_identifier", "")?.map(str::to_string);
    let session_id = openai_session_id(headers)?;

    let base = openai_body(OpenAiBodyBase {
        session_id,
        model: model.to_string(),
        messages: parsed.messages,
    });
    let echo = ResponsesEcho {
        instructions: instructions.clone(),
        max_output_tokens,
        temperature,
        top_p,
        tools: tools_echo,
        tool_choice: ToolChoiceEcho::of(tool_choice.as_ref().and_then(Option::as_ref)),
        text: TextConfig::of(response_format.as_ref()),
        reasoning_effort: reasoning_effort.map(|effort| effort.as_str().to_string()),
        user: user.clone(),
    };
    let body = ChatCompletionBody {
        temperature,
        max_tokens: max_output_tokens,
        system_override: instructions,
        tools,
        tool_choice: tool_choice.flatten(),
        top_p,
        reasoning_effort,
        response_format,
        wire_user: safety_identifier.or(user),
        ..base
    };
    Ok((body, ResponsesWireOpts { stream, echo }))
}

fn number(obj: &Map<String, Value>, key: &str) -> Result<Option<f32>> {
    present(obj, key)
        .map(|value| {
            value
                .as_f64()
                .map(|n| n as f32)
                .ok_or_else(|| refuse(INVALID_VALUE, key))
        })
        .transpose()
}

struct ParsedInput {
    messages: Vec<ClientMessage>,
}

enum InputItem {
    Message(ClientMessage),
    FunctionCall(ToolCall),
    FunctionOutput(ClientMessage),
}

fn parse_input(input: &Value) -> Result<ParsedInput> {
    let items = match input {
        Value::String(text) => vec![InputItem::Message(text_message("user", Some(text.clone())))],
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(index, item)| parse_input_item(item, &format!("input[{index}]")))
            .collect::<Result<Vec<_>>>()?,
        _ => return Err(refuse(INVALID_VALUE, "input")),
    };
    let messages = items.into_iter().fold(Vec::new(), append_item);
    Ok(ParsedInput { messages })
}

fn append_item(messages: Vec<ClientMessage>, item: InputItem) -> Vec<ClientMessage> {
    let mut messages = messages;
    match item {
        InputItem::Message(message) | InputItem::FunctionOutput(message) => {
            messages.push(message);
        }
        InputItem::FunctionCall(call) => match messages.pop() {
            Some(previous) if previous.role == "assistant" => {
                let calls = previous
                    .tool_calls
                    .unwrap_or_default()
                    .into_iter()
                    .chain([call])
                    .collect();
                messages.push(ClientMessage {
                    reasoning_content: None,
                    tool_calls: Some(calls),
                    ..previous
                });
            }
            other => {
                messages.extend(other);
                messages.push(ClientMessage {
                    reasoning_content: None,
                    tool_calls: Some(vec![call]),
                    ..text_message("assistant", None)
                });
            }
        },
    }
    messages
}

fn text_message(role: &str, content: Option<String>) -> ClientMessage {
    ClientMessage {
        reasoning_content: None,
        role: role.to_string(),
        content,
        tool_calls: None,
        tool_call_id: None,
        attachments: Vec::new(),
        remote_image_urls: Vec::new(),
    }
}

fn parse_input_item(item: &Value, prefix: &str) -> Result<InputItem> {
    let obj = object(item, prefix)?;
    let kind = match obj.get("type").and_then(Value::as_str) {
        Some(kind) => kind,
        None if obj.contains_key("role") => "message",
        None => return Err(refuse(MISSING_PARAMETER, join(prefix, "type"))),
    };
    match kind {
        "message" => parse_message_item(obj, prefix),
        "function_call" => {
            check_fields(obj, &FUNCTION_CALL_FIELDS, prefix)?;
            Ok(InputItem::FunctionCall(ToolCall {
                id: required_str(obj, "call_id", prefix)?.to_string(),
                r#type: "function".to_string(),
                function: ToolCallFunction {
                    name: required_str(obj, "name", prefix)?.to_string(),
                    arguments: required_str(obj, "arguments", prefix)?.to_string(),
                },
            }))
        }
        "function_call_output" => {
            check_fields(obj, &FUNCTION_OUTPUT_FIELDS, prefix)?;
            let call_id = required_str(obj, "call_id", prefix)?;
            let output = function_output_text(obj, prefix)?;
            Ok(InputItem::FunctionOutput(ClientMessage {
                tool_call_id: Some(call_id.to_string()),
                ..text_message("tool", Some(output))
            }))
        }
        _ => Err(refuse(UNSUPPORTED_VALUE, join(prefix, "type"))),
    }
}

fn function_output_text(obj: &Map<String, Value>, prefix: &str) -> Result<String> {
    let param = join(prefix, "output");
    match present(obj, "output") {
        None => Err(refuse(MISSING_PARAMETER, param)),
        Some(Value::String(text)) => Ok(text.clone()),
        Some(Value::Array(parts)) => parts
            .iter()
            .enumerate()
            .map(|(index, part)| {
                let part_prefix = format!("{param}[{index}]");
                let part = object(part, &part_prefix)?;
                if part.get("type").and_then(Value::as_str) != Some("input_text") {
                    return Err(refuse(UNSUPPORTED_VALUE, join(&part_prefix, "type")));
                }
                required_str(part, "text", &part_prefix)
                    .map(|text| ContentPart::Text(text.to_string()))
            })
            .collect::<Result<Vec<_>>>()
            .map(|parts| assemble_content(parts).text.unwrap_or_default()),
        Some(_) => Err(refuse(INVALID_VALUE, param)),
    }
}

fn parse_message_item(obj: &Map<String, Value>, prefix: &str) -> Result<InputItem> {
    check_fields(obj, &MESSAGE_ITEM_FIELDS, prefix)?;
    let role = match required_str(obj, "role", prefix)? {
        "user" => "user",
        "assistant" => "assistant",
        "system" | "developer" => "system",
        _ => return Err(refuse(UNSUPPORTED_VALUE, join(prefix, "role"))),
    };
    let content_prefix = join(prefix, "content");
    let content = match present(obj, "content") {
        None => return Err(refuse(MISSING_PARAMETER, content_prefix)),
        Some(Value::String(text)) => assemble_content(vec![ContentPart::Text(text.clone())]),
        Some(Value::Array(parts)) => parts
            .iter()
            .enumerate()
            .map(|(index, part)| {
                parse_content_part(part, role, &format!("{content_prefix}[{index}]"))
            })
            .collect::<Result<Vec<_>>>()
            .map(assemble_content)?,
        Some(_) => return Err(refuse(INVALID_VALUE, content_prefix)),
    };
    if content.text.is_none()
        && content.attachments.is_empty()
        && content.remote_image_urls.is_empty()
    {
        return Err(refuse(INVALID_VALUE, content_prefix));
    }
    Ok(InputItem::Message(ClientMessage {
        reasoning_content: None,
        attachments: content.attachments,
        remote_image_urls: content.remote_image_urls,
        ..text_message(role, content.text)
    }))
}

fn parse_content_part(part: &Value, role: &str, prefix: &str) -> Result<ContentPart> {
    let obj = object(part, prefix)?;
    let kind = obj.get("type").and_then(Value::as_str);
    match (role, kind) {
        ("assistant", Some("output_text")) => {
            reject_extra(obj, &["type", "text", "annotations", "logprobs"], prefix)?;
            Ok(ContentPart::Text(
                required_str(obj, "text", prefix)?.to_string(),
            ))
        }
        (_, Some("input_text")) if role != "assistant" => {
            reject_extra(obj, &["type", "text"], prefix)?;
            Ok(ContentPart::Text(
                required_str(obj, "text", prefix)?.to_string(),
            ))
        }
        (_, Some("input_image")) if role == "user" => {
            reject_extra(obj, &["type", "image_url", "file_id", "detail"], prefix)?;
            if present(obj, "file_id").is_some() {
                return Err(refuse(UNSUPPORTED_VALUE, join(prefix, "file_id")));
            }
            check_image_detail(obj, prefix)?;
            let url = required_str(obj, "image_url", prefix)?;
            image_reference(url, &join(prefix, "image_url")).map(ContentPart::Image)
        }
        _ => Err(refuse(UNSUPPORTED_VALUE, join(prefix, "type"))),
    }
}

fn reject_extra(obj: &Map<String, Value>, allowed: &[&str], prefix: &str) -> Result<()> {
    match obj
        .iter()
        .find(|(key, value)| !value.is_null() && !allowed.contains(&key.as_str()))
    {
        Some((key, _)) => Err(refuse(UNKNOWN_PARAMETER, join(prefix, key))),
        None => Ok(()),
    }
}

fn parse_tools(raw: &Value) -> Result<(Vec<ToolDefinition>, Vec<ToolEcho>)> {
    let items = raw
        .as_array()
        .ok_or_else(|| refuse(INVALID_VALUE, "tools"))?;
    let tools = items
        .iter()
        .enumerate()
        .map(|(index, tool)| {
            let prefix = format!("tools[{index}]");
            let obj = object(tool, &prefix)?;
            if obj.get("type").and_then(Value::as_str) != Some("function") {
                return Err(refuse(UNSUPPORTED_VALUE, join(&prefix, "type")));
            }
            function_tool(obj, &prefix, &["type"])
        })
        .collect::<Result<Vec<_>>>()?;
    let echo = tools
        .iter()
        .map(|tool| ToolEcho {
            kind: "function",
            name: tool.function.name.clone(),
            description: tool.function.description.clone(),
            parameters: tool.function.parameters.clone(),
            strict: false,
        })
        .collect();
    Ok((tools, echo))
}

fn map_tool_choice(value: &Value) -> Result<Option<gateway_core::request_options::ToolChoice>> {
    if tool_choice_mode(value) {
        return serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|_| refuse(UNSUPPORTED_VALUE, "tool_choice"));
    }
    let name = value
        .as_object()
        .filter(|obj| obj.get("type").and_then(Value::as_str) == Some("function"))
        .filter(|obj| obj.keys().all(|key| key == "type" || key == "name"))
        .and_then(|obj| obj.get("name"))
        .and_then(Value::as_str)
        .ok_or_else(|| refuse(UNSUPPORTED_VALUE, "tool_choice"))?;
    Ok(Some(gateway_core::request_options::ToolChoice::named(name)))
}

fn parse_text(
    raw: Option<&Value>,
) -> Result<Option<gateway_core::request_options::ResponseFormat>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let obj = object(raw, "text")?;
    check_fields(obj, &TEXT_FIELDS, "text")?;
    let Some(format) = present(obj, "format") else {
        return Ok(None);
    };
    let format_obj = object(format, "text.format")?;
    let response_format = match format_obj.get("type").and_then(Value::as_str) {
        Some("text") => {
            check_fields(format_obj, &JSON_OBJECT_FIELDS, "text.format")?;
            None
        }
        Some("json_object") => {
            check_fields(format_obj, &JSON_OBJECT_FIELDS, "text.format")?;
            Some(gateway_core::request_options::ResponseFormat::JsonObject {})
        }
        Some("json_schema") => {
            check_fields(format_obj, &JSON_SCHEMA_FIELDS, "text.format")?;
            let name = required_str(format_obj, "name", "text.format")?;
            let schema = present(format_obj, "schema")
                .and_then(Value::as_object)
                .ok_or_else(|| refuse(MISSING_PARAMETER, "text.format.schema"))?;
            let description = optional_str(format_obj, "description", "text.format")?;
            let strict = present(format_obj, "strict")
                .map(|value| {
                    value
                        .as_bool()
                        .ok_or_else(|| refuse(INVALID_VALUE, "text.format.strict"))
                })
                .transpose()?;
            Some(gateway_core::request_options::ResponseFormat::JsonSchema {
                json_schema: gateway_core::request_options::JsonSchemaFormat {
                    name: name.to_string(),
                    description: description.map(str::to_string),
                    schema: Some(schema.clone()),
                    strict,
                },
            })
        }
        _ => return Err(refuse(UNSUPPORTED_VALUE, "text.format.type")),
    };
    Ok(response_format)
}

fn parse_reasoning(raw: Option<&Value>) -> Result<Option<ReasoningEffort>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let obj = object(raw, "reasoning")?;
    check_fields(obj, &REASONING_FIELDS, "reasoning")?;
    present(obj, "effort")
        .map(|effort| {
            serde_json::from_value::<ReasoningEffort>(effort.clone())
                .map_err(|_| refuse(UNSUPPORTED_VALUE, "reasoning.effort"))
        })
        .transpose()
}
