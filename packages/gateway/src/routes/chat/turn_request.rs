use ellmgate_gateway_api::turn::{
    ReasoningEffort as WireEffort, TurnAttachment, TurnMessage, TurnRequest, TurnToolCall,
    TurnToolDefinition,
};

use super::{ChatCompletionBody, ClientAttachment, ClientMessage};
use crate::providers::{ReasoningEffort, ToolCall, ToolCallFunction, ToolDefinition, ToolFunction};

fn effort(wire: WireEffort) -> ReasoningEffort {
    match wire {
        WireEffort::None => ReasoningEffort::None,
        WireEffort::Minimal => ReasoningEffort::Minimal,
        WireEffort::Low => ReasoningEffort::Low,
        WireEffort::Medium => ReasoningEffort::Medium,
        WireEffort::High => ReasoningEffort::High,
        WireEffort::XHigh => ReasoningEffort::XHigh,
    }
}

fn tool_call(call: TurnToolCall) -> ToolCall {
    ToolCall {
        id: call.id,
        r#type: call.kind.as_str().to_string(),
        function: ToolCallFunction {
            name: call.function.name,
            arguments: call.function.arguments,
        },
    }
}

fn tool_definition(tool: TurnToolDefinition) -> ToolDefinition {
    ToolDefinition {
        r#type: tool.kind.as_str().to_string(),
        function: ToolFunction {
            name: tool.function.name,
            description: tool.function.description,
            parameters: serde_json::Value::Object(tool.function.parameters),
        },
    }
}

fn message(message: TurnMessage) -> ClientMessage {
    ClientMessage {
        reasoning_content: None,
        role: message.role.as_str().to_string(),
        content: message.content,
        tool_calls: message
            .tool_calls
            .map(|calls| calls.into_iter().map(tool_call).collect()),
        tool_call_id: message.tool_call_id,
        attachments: message.attachments.into_iter().map(attachment).collect(),
        remote_image_urls: Vec::new(),
    }
}

fn attachment(attachment: TurnAttachment) -> ClientAttachment {
    ClientAttachment {
        filename: attachment.filename,
        mime_type: attachment.mime_type,
        data_base64: attachment.data_base64,
    }
}

pub fn turn_body(session_id: uuid::Uuid, request: TurnRequest) -> ChatCompletionBody {
    {
        ChatCompletionBody {
            session_id,
            model: request.model,
            provider_id: request.provider_id,
            messages: request.messages.into_iter().map(message).collect(),
            temperature: request.temperature,
            max_tokens: request.max_tokens,
            persona_id: request.persona_id,
            persona_name: request.persona_name,
            skill_names: request.skill_names,
            mcp_names: request.mcp_names,
            declarative_plugin_names: request.declarative_plugin_names,
            system_override: request.system_override,
            attachments: request.attachments.into_iter().map(attachment).collect(),
            tools: request
                .tools
                .map(|tools| tools.into_iter().map(tool_definition).collect()),
            tool_choice: request.tool_choice.map(turn_tool_choice),
            top_p: request.top_p,
            store: None,
            reasoning_effort: request.reasoning_effort.map(effort),
            thinking_budget: None,
            response_format: None,
            stop: None,
            presence_penalty: None,
            frequency_penalty: None,
            seed: None,
            wire_user: None,
            tool_preferences: request.tool_preferences.into_iter().collect(),
            pending_remote_image_urls: Vec::new(),
            client_compaction: matches!(
                request.compaction,
                ellmgate_gateway_api::turn::TurnCompaction::Client
            ),
            client_omitted_attachments: request.omitted_attachments,
        }
    }
}

fn turn_tool_choice(
    choice: ellmgate_gateway_api::turn::TurnToolChoice,
) -> gateway_core::request_options::ToolChoice {
    use ellmgate_gateway_api::turn::TurnToolChoice;
    use gateway_core::request_options::{ToolChoice, ToolChoiceMode};
    ToolChoice::Mode(match choice {
        TurnToolChoice::Auto => ToolChoiceMode::Auto,
        TurnToolChoice::None => ToolChoiceMode::None,
        TurnToolChoice::Required => ToolChoiceMode::Required,
    })
}

#[cfg(test)]
#[path = "turn_request_tests.rs"]
mod tests;
