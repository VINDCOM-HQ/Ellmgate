use serde_json::json;

use super::{native_body, stream::NativeStream};
use crate::providers::{ChatEvent, ChatRequest, ProviderExtras};

#[test]
fn native_context_is_sent_as_a_runner_option() {
    let request = ChatRequest {
        model: "gemma4:lab".into(),
        max_tokens: Some(512),
        ..ChatRequest::default()
    };

    let body = native_body(&request, &ProviderExtras::default(), Some(16384)).unwrap();

    assert_eq!(body["options"]["num_ctx"], json!(16384));
    assert_eq!(body["options"]["num_predict"], json!(512));
    assert_eq!(body["truncate"], false);
    assert_eq!(body["shift"], false);
    assert!(native_body(&request, &ProviderExtras::default(), Some(0)).is_err());
    assert!(native_body(&request, &ProviderExtras::default(), Some(262145)).is_err());
}

#[test]
fn native_stream_emits_tool_calls_usage_and_finish_in_order() {
    let mut stream = NativeStream::default();
    let tool = br#"{"message":{"tool_calls":[{"function":{"name":"inspect","arguments":{"file":"README.md"}}}]},"done":false}"#;
    let done = br#"{"done":true,"done_reason":"stop","prompt_eval_count":27,"eval_count":4}"#;
    let events = stream.decode(tool).unwrap();
    assert!(matches!(
        events.as_slice(),
        [ChatEvent::ToolCall { name, arguments, .. }] if name == "inspect" && arguments == r#"{"file":"README.md"}"#
    ));
    let events = stream.decode(done).unwrap();
    assert!(matches!(
        events.as_slice(),
        [ChatEvent::Usage { prompt_tokens: 27, completion_tokens: 4, .. }, ChatEvent::Done { finish_reason }] if finish_reason == "tool_calls"
    ));
}

#[test]
fn native_tool_result_is_bound_to_its_tool_name() {
    use crate::providers::{ChatMessage, MessageRole, ToolCall, ToolCallFunction};

    let assistant = ChatMessage {
        tool_calls: Some(vec![ToolCall {
            id: "call_read".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "inspect".into(),
                arguments: r#"{"file":"README.md"}"#.into(),
            },
        }]),
        ..ChatMessage::text(MessageRole::Assistant, String::new())
    };
    let result = ChatMessage {
        tool_call_id: Some("call_read".into()),
        ..ChatMessage::text(MessageRole::Tool, "sample file".into())
    };
    let request = ChatRequest {
        model: "gemma4:lab".into(),
        messages: vec![assistant, result],
        ..ChatRequest::default()
    };
    let body = native_body(&request, &ProviderExtras::default(), None).unwrap();

    assert_eq!(
        body["messages"][0]["tool_calls"][0]["function"]["arguments"],
        json!({ "file": "README.md" })
    );
    assert_eq!(body["messages"][1]["tool_name"], "inspect");
    assert_eq!(body["messages"][1]["content"], "sample file");
}

#[test]
fn scoped_ca_bundle_accepts_a_current_certificate_authority() {
    let authority = crate::outbound::test_support::TestCa::new("Ollama fixture authority");
    let roots = crate::outbound::ExtraRoots::parse_scoped_ca(&authority.pem).unwrap();

    assert_eq!(roots.certificates().len(), 1);
}

#[test]
fn upstream_context_overflow_is_reported_as_a_typed_failure() {
    use crate::providers::ProviderError;
    let mut stream = NativeStream::default();
    let reply = br#"{"error":"input length exceeds the context window"}"#;

    assert!(matches!(
        stream.decode(reply),
        Err(ProviderError::ContextWindowExceeded)
    ));
}

#[test]
fn native_route_preserves_the_path_prefix_of_a_compatible_url() {
    use secrecy::SecretString;

    let credential = crate::providers::Credential::new(SecretString::from("fixture-only"))
        .with_base_url("https://ollama.test/runtime/v1/");
    assert_eq!(
        super::ollama_https_root(&credential).unwrap(),
        "https://ollama.test/runtime"
    );
}
