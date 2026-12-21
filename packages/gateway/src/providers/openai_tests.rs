use super::*;
use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ReasoningEffort, ToolCall, ToolCallFunction,
    ToolDefinition, ToolFunction,
};

fn req_with(messages: Vec<ChatMessage>, tools: Option<Vec<ToolDefinition>>) -> ChatRequest {
    ChatRequest {
        model: "gpt-4o".into(),
        messages,
        temperature: None,
        max_tokens: None,
        tools,
        ..Default::default()
    }
}

#[test]
fn new_targets_the_openai_endpoint() {
    let p = OpenAiProvider::new().expect("provider");
    assert_eq!(p.endpoint, OPENAI);
}

fn credential(base_url: Option<&str>) -> Credential {
    let key = Credential::new(secrecy::SecretString::from("sk-test".to_string()));
    match base_url {
        Some(url) => key.with_base_url(url),
        None => key,
    }
}

#[tokio::test]
async fn an_operator_hosted_id_without_a_base_url_fails_closed() {
    let provider = OpenAiProvider::for_endpoint(OpenAiEndpoint {
        reasoning_history_field: None,
        default_api_root: None,
        vendor_suffixes: &[],
        output_limit: super::super::openai_endpoints::OutputLimit::MaxTokens,
    })
    .expect("provider");
    let error = provider
        .resolve_root(&credential(None))
        .await
        .expect_err("no base_url must refuse");
    assert!(
        matches!(&error, ProviderError::NotConfigured(message) if *message == PROVIDER_BASE_URL_REQUIRED),
        "{error:?}"
    );
}

#[tokio::test]
async fn an_operator_hosted_id_never_falls_back_to_a_vendor_host() {
    let provider = OpenAiProvider::for_endpoint(OpenAiEndpoint {
        reasoning_history_field: None,
        default_api_root: None,
        vendor_suffixes: &[],
        output_limit: super::super::openai_endpoints::OutputLimit::MaxTokens,
    })
    .expect("provider");
    let error = provider
        .resolve_root(&credential(Some("https://api.openai.com/v1")))
        .await
        .expect_err("a vendor host is not an operator host");
    assert!(
        matches!(error, ProviderError::NotConfigured(_)),
        "{error:?}"
    );
}

#[tokio::test]
async fn a_vendor_base_url_outside_its_own_suffixes_is_refused() {
    let groq = super::super::openai_endpoints::OPENAI_FAMILY_ENDPOINTS
        .into_iter()
        .find(|(id, _)| *id == "groq")
        .map(|(_, endpoint)| endpoint)
        .expect("groq registered");
    let provider = OpenAiProvider::for_endpoint(groq).expect("provider");
    let error = provider
        .resolve_root(&credential(Some("https://api.mistral.ai/v1")))
        .await
        .expect_err("groq credentials must not reach mistral");
    assert!(
        matches!(error, ProviderError::NotConfigured(_)),
        "{error:?}"
    );
}

#[test]
fn is_openai_direct_host_matches_the_default_and_subdomains() {
    for base in [
        "https://api.openai.com",
        "https://api.openai.com/",
        "HTTPS://API.OPENAI.COM",
        "https://eu.api.openai.com",
    ] {
        assert!(
            is_openai_direct_host(base),
            "{base} should be OpenAI-direct"
        );
    }
}

#[test]
fn is_openai_direct_host_rejects_every_other_vendor_sharing_this_adapter() {
    for base in [
        "https://api.deepseek.com/v1",
        "https://ai-gateway.vercel.sh/v1",
        "https://api.x.ai/v1",
        "https://api.fireworks.ai/inference/v1",
        "https://api.groq.com",
        "https://api.cerebras.ai",
        "https://api.mistral.ai",
        "https://api.perplexity.ai",
        "https://api.together.ai",
        "https://openrouter.ai/api",
    ] {
        assert!(
            !is_openai_direct_host(base),
            "{base} must NOT be treated as OpenAI-direct"
        );
    }
}

#[test]
fn is_openai_direct_host_rejects_suffix_smuggling_and_garbage() {
    for base in [
        "https://evil.com/api.openai.com",
        "https://notopenai.com",
        "not a url",
        "",
    ] {
        assert!(
            !is_openai_direct_host(base),
            "{base} must NOT be treated as OpenAI-direct"
        );
    }
}

#[test]
fn build_body_passes_tools_through_in_openai_shape() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "get_weather".into(),
            description: Some("Get the weather".into()),
            parameters: serde_json::json!({"type":"object","properties":{}}),
        },
    }];
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        Some(tools),
    );
    let body = build_body(&req);
    let t = &body["tools"][0];
    assert_eq!(t["type"], "function");
    assert_eq!(t["function"]["name"], "get_weather");
    assert_eq!(t["function"]["description"], "Get the weather");
    assert_eq!(t["function"]["parameters"]["type"], "object");
    assert!(body.get("tool_choice").is_none());
}

#[test]
fn build_body_omits_tool_description_when_absent() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "ping".into(),
            description: None,
            parameters: serde_json::json!({"type":"object"}),
        },
    }];
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        Some(tools),
    );
    let body = build_body(&req);
    let function = &body["tools"][0]["function"];
    assert_eq!(function["name"], "ping");
    assert!(function.get("description").is_none());
}

#[test]
fn build_body_omits_tools_when_absent() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req);
    assert!(body.get("tools").is_none());
    assert_eq!(body["messages"][0]["content"], "Hi");
}

#[test]
fn build_body_serializes_assistant_tool_calls() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "call_1".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "get_weather".into(),
                arguments: r#"{"city":"Perth"}"#.into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "weather?".into()),
            assistant,
        ],
        None,
    );
    let body = build_body(&req);
    let msg = &body["messages"][1];
    assert_eq!(msg["role"], "assistant");
    assert!(msg["content"].is_null());
    let call = &msg["tool_calls"][0];
    assert_eq!(call["id"], "call_1");
    assert_eq!(call["type"], "function");
    assert_eq!(call["function"]["name"], "get_weather");
    assert_eq!(call["function"]["arguments"], r#"{"city":"Perth"}"#);
}

#[test]
fn build_body_keeps_assistant_text_alongside_tool_calls() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: "Let me check.".into(),
        tool_calls: Some(vec![ToolCall {
            id: "call_2".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "search".into(),
                arguments: "{}".into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let req = req_with(vec![assistant], None);
    let body = build_body(&req);
    let msg = &body["messages"][0];
    assert_eq!(msg["content"], "Let me check.");
    assert_eq!(msg["tool_calls"][0]["id"], "call_2");
}

#[test]
fn build_body_translates_tool_result_turn() {
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "18C and sunny".into(),
        tool_calls: None,
        tool_call_id: Some("call_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![tool_result], None);
    let body = build_body(&req);
    let msg = &body["messages"][0];
    assert_eq!(msg["role"], "tool");
    assert_eq!(msg["tool_call_id"], "call_1");
    assert_eq!(msg["content"], "18C and sunny");
    assert!(msg.get("tool_calls").is_none());
}

#[test]
fn build_body_plain_messages_stay_string_content() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::System, "Be brief".into()),
            ChatMessage::text(MessageRole::User, "Hi".into()),
        ],
        None,
    );
    let body = build_body(&req);
    assert_eq!(body["messages"][0]["role"], "system");
    assert_eq!(body["messages"][0]["content"], "Be brief");
    assert_eq!(body["messages"][1]["role"], "user");
    assert_eq!(body["messages"][1]["content"], "Hi");
}

fn req_store_reasoning(
    model: &str,
    store: Option<bool>,
    reasoning_effort: Option<ReasoningEffort>,
) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        store,
        reasoning_effort,
        ..Default::default()
    }
}

#[test]
fn build_body_defaults_store_to_false_when_absent() {
    let req = req_store_reasoning("gpt-4o", None, None);
    let body = build_body(&req);
    assert_eq!(
        body["store"], false,
        "store must default to false to preserve the non-retention posture"
    );
}

#[test]
fn build_body_forwards_explicit_store_true() {
    let req = req_store_reasoning("gpt-4o", Some(true), None);
    let body = build_body(&req);
    assert_eq!(body["store"], true);
}

#[test]
fn build_body_forwards_explicit_store_false() {
    let req = req_store_reasoning("gpt-5", Some(false), None);
    let body = build_body(&req);
    assert_eq!(body["store"], false);
}

#[test]
fn build_body_forwards_reasoning_effort_for_reasoning_model() {
    let req = req_store_reasoning("gpt-5", None, Some(ReasoningEffort::High));
    let body = build_body(&req);
    assert_eq!(body["reasoning_effort"], "high");
}

#[test]
fn build_body_forwards_reasoning_effort_for_o_series() {
    let req = req_store_reasoning("o3-2025-04-16", None, Some(ReasoningEffort::Medium));
    let body = build_body(&req);
    assert_eq!(body["reasoning_effort"], "medium");
}

#[test]
fn build_body_forwards_every_reasoning_effort_unchanged() {
    for (effort, wire) in [
        (ReasoningEffort::None, "none"),
        (ReasoningEffort::Minimal, "minimal"),
        (ReasoningEffort::Low, "low"),
        (ReasoningEffort::Medium, "medium"),
        (ReasoningEffort::High, "high"),
        (ReasoningEffort::XHigh, "xhigh"),
    ] {
        let req = req_store_reasoning("gpt-5", None, Some(effort));
        let body = build_body(&req);
        assert_eq!(body["reasoning_effort"], wire, "{wire}");
    }
}

#[test]
fn build_body_omits_reasoning_effort_for_non_reasoning_model() {
    let req = req_store_reasoning("gpt-4o", None, Some(ReasoningEffort::High));
    let body = build_body(&req);
    assert!(
        body.get("reasoning_effort").is_none(),
        "gpt-4o is non-reasoning and rejects reasoning_effort"
    );
}

#[test]
fn the_admin_reasoning_flag_sends_the_effort_for_a_model_the_id_rule_would_skip() {
    let req = ChatRequest {
        reasoning_model: Some(true),
        ..req_store_reasoning("llama3.3:70b", None, Some(ReasoningEffort::Low))
    };
    let body = build_body(&req);
    assert_eq!(body["reasoning_effort"], "low");
}

#[test]
fn the_admin_reasoning_flag_withholds_the_effort_from_a_model_the_id_rule_would_send_it_to() {
    let req = ChatRequest {
        reasoning_model: Some(false),
        ..req_store_reasoning("deepseek-r1:14b", None, Some(ReasoningEffort::High))
    };
    let body = build_body(&req);
    assert!(body.get("reasoning_effort").is_none());
}

#[test]
fn build_body_gates_max_tokens_and_temperature_on_reasoning() {
    let reasoning = ChatRequest {
        model: "gpt-5".into(),
        max_tokens: Some(256),
        temperature: Some(0.7),
        ..Default::default()
    };
    let body = build_body(&reasoning);
    assert_eq!(body["max_completion_tokens"], 256);
    assert!(body.get("max_tokens").is_none());
    assert!(
        body.get("temperature").is_none(),
        "reasoning models reject temperature"
    );

    let classic = ChatRequest {
        model: "gpt-4o".into(),
        max_tokens: Some(256),
        temperature: Some(0.7),
        ..Default::default()
    };
    let body = build_body(&classic);
    assert_eq!(body["max_tokens"], 256);
    assert!(body.get("max_completion_tokens").is_none());
    assert!(body.get("temperature").is_some());
}

#[test]
fn build_body_omits_reasoning_effort_for_gpt5_chat() {
    let req = req_store_reasoning("gpt-5-chat-latest", None, Some(ReasoningEffort::Low));
    let body = build_body(&req);
    assert!(body.get("reasoning_effort").is_none());
}

#[test]
fn build_body_omits_reasoning_effort_when_client_absent() {
    let req = req_store_reasoning("gpt-5", None, None);
    let body = build_body(&req);
    assert!(body.get("reasoning_effort").is_none());
}

#[test]
fn is_reasoning_model_allowlist() {
    for id in [
        "gpt-5",
        "gpt-5-2025-08-07",
        "gpt-5.2",
        "o1",
        "o1-2024-12-17",
        "o3",
        "o3-mini",
        "o4-mini",
        "gpt-oss:20b",
        "deepseek-r1:14b",
        "qwen3:30b",
        "qwq",
        "magistral-small",
        "my-custom-thinking-model",
    ] {
        assert!(is_reasoning_model(id), "{id} should be reasoning-capable");
    }
    for id in [
        "gpt-4o",
        "gpt-4.1",
        "gpt-3.5-turbo",
        "gpt-5-chat",
        "gpt-5-chat-latest",
        "o1-mini",
        "o1-mini-2024-09-12",
        "command-r-plus",
        "gemma4:31b",
        "llama3.2:3b",
        "",
    ] {
        assert!(
            !is_reasoning_model(id),
            "{id} must NOT be reasoning-capable"
        );
    }
}

fn embed_req(input: Vec<&str>, dimensions: Option<u32>) -> EmbeddingsRequest {
    EmbeddingsRequest {
        model: "text-embedding-3-small".into(),
        input: input.into_iter().map(|s| s.to_string()).collect(),
        dimensions,
    }
}

#[test]
fn build_embeddings_body_includes_model_and_float_format() {
    let req = embed_req(vec!["hello", "world"], None);
    let body = build_embeddings_body(&req, &req.model);
    assert_eq!(body["model"], "text-embedding-3-small");
    assert_eq!(body["encoding_format"], "float");
    assert_eq!(body["input"][0], "hello");
    assert_eq!(body["input"][1], "world");
    assert!(body.get("dimensions").is_none());
}

#[test]
fn build_embeddings_body_passes_dimensions_and_omits_model_for_azure() {
    let req = embed_req(vec!["x"], Some(256));
    let body = build_embeddings_body(&req, "");
    assert!(body.get("model").is_none());
    assert_eq!(body["dimensions"], 256);
}

fn embeddings_reply(json: serde_json::Value) -> Result<OpenAiEmbeddingsReply, serde_json::Error> {
    serde_json::from_value(json)
}

#[test]
fn parse_embeddings_response_maps_vectors_and_usage() {
    let json = serde_json::json!({
        "object": "list",
        "data": [
            { "object": "embedding", "index": 0, "embedding": [0.1, 0.2, 0.3] },
            { "object": "embedding", "index": 1, "embedding": [0.4, 0.5] }
        ],
        "model": "text-embedding-3-small",
        "usage": { "prompt_tokens": 7, "total_tokens": 7 }
    });
    let resp = parse_embeddings_response(embeddings_reply(json).unwrap());
    assert_eq!(resp.embeddings.len(), 2);
    assert_eq!(resp.embeddings[0].index, 0);
    assert_eq!(resp.embeddings[0].vector, vec![0.1f32, 0.2, 0.3]);
    assert_eq!(resp.embeddings[1].index, 1);
    assert_eq!(resp.embeddings[1].vector, vec![0.4f32, 0.5]);
    assert_eq!(resp.prompt_tokens, 7);
}

#[test]
fn parse_embeddings_response_defaults_index_and_tokens() {
    let json = serde_json::json!({
        "data": [ { "embedding": [1.0] }, { "embedding": [2] } ]
    });
    let resp = parse_embeddings_response(embeddings_reply(json).unwrap());
    assert_eq!(resp.embeddings[0].index, 0);
    assert_eq!(resp.embeddings[1].index, 1);
    assert_eq!(resp.embeddings[1].vector, vec![2.0f32]);
    assert_eq!(resp.prompt_tokens, 0);
}

#[test]
fn an_embeddings_reply_without_data_or_with_a_non_numeric_vector_is_refused() {
    assert!(embeddings_reply(serde_json::json!({ "object": "list" })).is_err());
    assert!(
        embeddings_reply(serde_json::json!({
            "data": [ { "embedding": [0.1, "oops"] } ]
        }))
        .is_err()
    );
}

fn carried_image(name: &str) -> crate::providers::Attachment {
    crate::providers::Attachment {
        filename: name.to_string(),
        mime_type: "image/png".to_string(),
        data: name.as_bytes().to_vec(),
        kind: crate::providers::AttachmentKind::Image,
    }
}

fn carried_conversation() -> Vec<ChatMessage> {
    vec![
        ChatMessage {
            reasoning: None,
            attachments: vec![carried_image("earlier-image")],
            ..ChatMessage::text(MessageRole::User, "first question".into())
        },
        ChatMessage::text(MessageRole::Assistant, "first answer".into()),
        ChatMessage {
            reasoning: None,
            attachments: vec![carried_image("latest-image")],
            ..ChatMessage::text(MessageRole::User, "second question".into())
        },
    ]
}

fn encoded(name: &str) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(name.as_bytes())
}

fn position_of(body: &serde_json::Value, needle: &str) -> Option<usize> {
    body.to_string().find(needle)
}

fn assert_each_image_follows_its_own_question(body: &serde_json::Value) {
    let first = position_of(body, "first question").expect("first question");
    let earlier = position_of(body, &encoded("earlier-image")).expect("earlier image sent");
    let answer = position_of(body, "first answer").expect("answer");
    let second = position_of(body, "second question").expect("second question");
    let latest = position_of(body, &encoded("latest-image")).expect("latest image sent");
    assert!(first < earlier && earlier < answer, "{body}");
    assert!(answer < second && second < latest, "{body}");
}

#[test]
fn every_user_message_carries_its_own_attachments() {
    let body = build_body(&req_with(carried_conversation(), None));
    assert_each_image_follows_its_own_question(&body);
}
