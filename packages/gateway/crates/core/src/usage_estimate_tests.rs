use super::*;
use crate::providers::{ChatMessage, MessageRole, ToolCallFunction};

fn request(prompt: &str) -> ChatRequest {
    ChatRequest {
        messages: vec![ChatMessage {
            reasoning: None,
            role: MessageRole::User,
            content: prompt.to_string(),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
        }],
        ..ChatRequest::default()
    }
}

#[test]
fn a_disconnect_before_any_usage_frame_records_an_estimate_not_zero() {
    let estimate = estimate_unreported_usage(false, &request(&"a".repeat(400)), 80)
        .expect("billed call must be estimated");
    assert_eq!(estimate.prompt_tokens, 100);
    assert_eq!(estimate.completion_tokens, 20);
}

#[test]
fn a_disconnect_before_any_output_still_charges_the_prompt() {
    let estimate =
        estimate_unreported_usage(false, &request("hello"), 0).expect("prompt was sent upstream");
    assert!(estimate.prompt_tokens > 0);
    assert_eq!(estimate.completion_tokens, 0);
}

#[test]
fn a_success_without_a_usage_frame_is_estimated() {
    assert!(estimate_unreported_usage(false, &request("hi"), 4).is_some());
}

#[test]
fn reported_usage_is_never_overridden() {
    assert!(estimate_unreported_usage(true, &request("hi"), 4).is_none());
}

#[test]
fn an_opened_call_that_failed_before_any_output_is_charged_the_prompt_estimate() {
    let estimate = estimate_unreported_usage(false, &request("hi"), 0);
    assert!(estimate.is_some_and(|usage| usage.prompt_tokens >= 1 && usage.completion_tokens == 0));
}

#[test]
fn an_error_after_output_was_received_is_estimated() {
    assert!(estimate_unreported_usage(false, &request("hi"), 12).is_some());
}

#[test]
fn an_empty_prompt_still_estimates_at_least_one_prompt_token() {
    let estimate = estimate_unreported_usage(false, &request(""), 0).unwrap();
    assert_eq!(estimate.prompt_tokens, 1);
}

#[test]
fn prompt_size_counts_tool_calls_and_tool_definitions() {
    let call = crate::providers::ToolCall {
        id: "c1".into(),
        r#type: "function".into(),
        function: ToolCallFunction {
            name: "read".into(),
            arguments: "{\"path\":\"a\"}".into(),
        },
    };
    let mut with_tools = request("x");
    with_tools.messages.push(ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![call]),
        tool_call_id: None,
        attachments: Vec::new(),
    });
    with_tools.tools = Some(vec![crate::providers::ToolDefinition {
        r#type: "function".into(),
        function: crate::providers::ToolFunction {
            name: "read".into(),
            description: Some("Read a file".into()),
            parameters: serde_json::json!({"type": "object"}),
        },
    }]);
    assert!(prompt_chars(&with_tools) > prompt_chars(&request("x")) + 16);
}

fn attachment(kind: crate::providers::AttachmentKind) -> crate::providers::Attachment {
    crate::providers::Attachment {
        filename: "f".into(),
        mime_type: "image/png".into(),
        data: vec![0u8; 16],
        kind,
    }
}

#[test]
fn image_and_pdf_parts_are_charged_in_a_disconnect_estimate() {
    let plain = estimate_unreported_usage(false, &request(&"a".repeat(40)), 0).expect("estimated");
    let mut with_parts = request(&"a".repeat(40));
    with_parts.messages[0].attachments = vec![
        attachment(crate::providers::AttachmentKind::Image),
        attachment(crate::providers::AttachmentKind::Pdf),
    ];
    with_parts.messages.push(crate::providers::ChatMessage {
        reasoning: None,
        attachments: vec![attachment(crate::providers::AttachmentKind::Image)],
        ..crate::providers::ChatMessage::text(crate::providers::MessageRole::User, String::new())
    });
    let estimate = estimate_unreported_usage(false, &with_parts, 0).expect("estimated");
    assert_eq!(
        estimate.prompt_tokens,
        plain.prompt_tokens + 2 * ESTIMATE_TOKENS_PER_IMAGE + ESTIMATE_TOKENS_PER_PDF
    );
}
