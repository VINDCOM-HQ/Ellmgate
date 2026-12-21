use super::*;
use crate::providers::{ChatMessage, ChatRequest, MessageRole, ToolCall, ToolCallFunction};
use crate::routes::compat::{self, WireMode};
use futures::StreamExt;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn reasoning_http_round_trip_preserves_multiturn_tool_history() {
    for (provider_id, reasoning_field) in [
        ("ollama", "reasoning"),
        ("deepseek", "reasoning_content"),
        ("openai-compatible", "reasoning_content"),
    ] {
        let recorded = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = recorded.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router = axum::Router::new().route("/v1/chat/completions", axum::routing::post(move |axum::Json(body): axum::Json<Value>| {
            let sink = sink.clone();
            async move {
                sink.lock().unwrap().push(body);
                let delta = json!({reasoning_field:"fixture continuation", "tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"read","arguments":"{}"}}]});
                let chunk = json!({"choices":[{"index":0,"delta":delta,"finish_reason":null}]});
                let done = json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
                ([("content-type", "text/event-stream")], format!("data: {chunk}\n\ndata: {done}\n\ndata: [DONE]\n\n"))
            }
        }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let (_, endpoint) = super::super::openai_endpoints::OPENAI_FAMILY_ENDPOINTS
            .iter()
            .find(|(id, _)| *id == provider_id)
            .unwrap();
        let mut request = ChatRequest {
            model: "fixture-model".into(),
            messages: vec![ChatMessage::text(
                MessageRole::User,
                "fixture request".into(),
            )],
            ..Default::default()
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        for turn in 0..2 {
            let body = build_endpoint_body(
                &request,
                "fixture-model",
                &ProviderExtras::default(),
                endpoint,
            );
            let response = http
                .post(format!("http://{address}/v1/chat/completions"))
                .json(&body)
                .send()
                .await
                .unwrap();
            let mut stream = spawn_openai_stream(response, "fixture").unwrap();
            let mut reasoning = String::new();
            let mut calls = Vec::new();
            while let Some(event) = stream.next().await {
                match event.unwrap() {
                    ChatEvent::Reasoning { thinking } => reasoning.push_str(&thinking),
                    ChatEvent::ToolCall {
                        id,
                        name,
                        arguments,
                    } => calls.push(ToolCall {
                        id,
                        r#type: "function".into(),
                        function: ToolCallFunction { name, arguments },
                    }),
                    _ => {}
                }
            }
            assert_eq!(reasoning, "fixture continuation");
            assert_eq!(calls.len(), 1);
            let meta = compat::OpenAiChunkMeta::new(uuid::Uuid::new_v4(), "fixture/model".into());
            let usage = compat::WireUsage {
                prompt_tokens: 1,
                completion_tokens: 1,
                cached_tokens: 0,
                reasoning_tokens: 1,
            };
            let completion = serde_json::to_value(compat::openai_chat_completion(
                &meta,
                "",
                Some(&reasoning),
                &calls,
                &usage,
                "tool_calls",
            ))
            .unwrap();
            let chunk =
                serde_json::to_value(compat::openai_reasoning_chunk(&meta, &reasoning)).unwrap();
            assert_eq!(
                completion["choices"][0]["message"]["reasoning_content"],
                chunk["choices"][0]["delta"]["reasoning_content"]
            );
            if turn == 0 {
                let mut assistant = completion["choices"][0]["message"].clone();
                assistant.as_object_mut().unwrap().remove("refusal");
                let raw = json!({"model":"fixture/model", "messages":[{"role":"user","content":"fixture request"}, assistant, {"role":"tool","tool_call_id":"call_fixture","content":"fixture result"}], "tools":[{"type":"function","function":{"name":"read","parameters":{"type":"object"}}}]});
                let (parsed, _, _) =
                    compat::parse_chat_body(WireMode::OpenAi, &axum::http::HeaderMap::new(), raw)
                        .unwrap();
                request.messages =
                    crate::routes::chat::turn_history::client_turn_messages(&parsed.messages)
                        .unwrap();
                request.tools = parsed.tools;
            }
        }
        let bodies = recorded.lock().unwrap();
        assert_eq!(bodies.len(), 2);
        assert_eq!(
            bodies[1]["messages"][1][reasoning_field],
            "fixture continuation"
        );
        assert_eq!(
            bodies[1]["messages"][1]["tool_calls"][0]["id"],
            "call_fixture"
        );
        assert_eq!(bodies[1]["messages"][2]["tool_call_id"], "call_fixture");
        assert_eq!(bodies[1]["tools"][0]["function"]["name"], "read");
        server.abort();
    }
}
