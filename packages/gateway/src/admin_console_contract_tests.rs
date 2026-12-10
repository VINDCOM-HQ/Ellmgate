use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::*;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};
use crate::utf16_limits::utf16_len;

const ARGUMENTS_TOO_LARGE: &str = "Tool arguments are too large (at most 100000 characters)";

#[derive(Clone, Default)]
struct ConsoleRecorder {
    seen: Arc<Mutex<Vec<serde_json::Value>>>,
}

impl ConsoleRecorder {
    fn bodies(&self) -> Vec<serde_json::Value> {
        self.seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

async fn record_policy(
    State(recorder): State<ConsoleRecorder>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    recorder
        .seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .push(body);
    Json(serde_json::json!({ "data": { "allow": true } }))
}

async fn record_tool_call(
    State(recorder): State<ConsoleRecorder>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    recorder
        .seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .push(body);
    Json(serde_json::json!({ "data": { "output": "ok" } }))
}

async fn record_task_resolution(
    State(recorder): State<ConsoleRecorder>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    recorder
        .seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .push(body);
    Json(serde_json::json!({
        "data": {
            "subagentType": "explore",
            "systemPrompt": "You explore.",
            "userContent": "[Task: Look]\n\nLook around"
        }
    }))
}

async fn console() -> (HttpAdminClient, ConsoleRecorder) {
    let recorder = ConsoleRecorder::default();
    let app = Router::new()
        .route(
            "/internal/v1/gateway/policy-evaluations",
            post(record_policy),
        )
        .route(
            "/internal/v1/gateway/users/{user}/agent-tools/calls",
            post(record_tool_call),
        )
        .route(
            "/internal/v1/gateway/users/{user}/agent-tools/task-resolutions",
            post(record_task_resolution),
        )
        .layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024))
        .with_state(recorder.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr: SocketAddr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let client = HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: Some(TenantId::new(DEPLOYMENT_TENANT)),
        base_url: format!("http://{addr}"),
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    };
    (client, recorder)
}

const DEPLOYMENT_TENANT: uuid::Uuid =
    uuid::Uuid::from_u128(0x1111_0000_0000_4000_8000_0000_0000_0001);

fn user() -> AuthContext {
    AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(DEPLOYMENT_TENANT),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-desktop",
    ))
}

fn sent_prompt(recorder: &ConsoleRecorder) -> String {
    let bodies = recorder.bodies();
    assert_eq!(bodies.len(), 1);
    bodies[0]["prompt"]
        .as_str()
        .expect("prompt string")
        .to_string()
}

fn internal_message(error: GatewayError) -> String {
    match error {
        GatewayError::Internal(inner) => inner.to_string(),
        other => panic!("expected an internal tool error, got {other:?}"),
    }
}

#[tokio::test]
async fn a_prompt_within_the_console_limit_is_sent_whole() {
    let (client, recorder) = console().await;
    let prompt = "héllo \u{1F600} wörld";
    client
        .evaluate_policy(&user(), prompt)
        .await
        .expect("policy");
    assert_eq!(sent_prompt(&recorder), prompt);
}

#[tokio::test]
async fn a_prompt_past_the_old_200k_cut_is_sent_whole() {
    let (client, recorder) = console().await;
    let prompt = format!("{}exfiltrate", "a".repeat(500_000));
    client
        .evaluate_policy(&user(), &prompt)
        .await
        .expect("policy");
    assert_eq!(sent_prompt(&recorder), prompt);
}

#[tokio::test]
async fn a_prompt_over_the_console_limit_is_refused_without_calling_the_console() {
    let (client, recorder) = console().await;
    let prompt = format!("{}\u{1F600}", "a".repeat(1_999_999));
    assert_eq!(utf16_len(&prompt), 2_000_001);
    let error = client
        .evaluate_policy(&user(), &prompt)
        .await
        .expect_err("refused");
    assert!(
        matches!(error, GatewayError::PromptTooLargeForPolicy),
        "expected the oversized-prompt refusal, got {error:?}"
    );
    assert!(recorder.bodies().is_empty());
}

#[tokio::test]
async fn a_prompt_of_exactly_the_limit_is_sent_whole() {
    let (client, recorder) = console().await;
    let prompt = format!("{}\u{1F600}", "a".repeat(1_999_998));
    assert_eq!(utf16_len(&prompt), 2_000_000);
    client
        .evaluate_policy(&user(), &prompt)
        .await
        .expect("policy");
    assert_eq!(sent_prompt(&recorder), prompt);
}

fn arguments_of(units: usize) -> String {
    let filler = units - utf16_len("{\"q\":\"\"}");
    format!("{{\"q\":\"{}\"}}", "a".repeat(filler))
}

#[tokio::test]
async fn oversized_tool_arguments_are_refused_without_calling_the_console() {
    let (client, recorder) = console().await;
    let arguments = format!("{}\u{1F600}", arguments_of(99_999));
    assert_eq!(utf16_len(&arguments), 100_001);
    let error = client
        .call_agent_tool(&user(), "websearch", &arguments, "build", None, None)
        .await
        .expect_err("refused");
    assert_eq!(internal_message(error), ARGUMENTS_TOO_LARGE);
    assert!(recorder.bodies().is_empty());
}

#[tokio::test]
async fn tool_arguments_at_the_limit_reach_the_console() {
    let (client, recorder) = console().await;
    let arguments = arguments_of(100_000);
    let output = client
        .call_agent_tool(&user(), "websearch", &arguments, "build", None, None)
        .await
        .expect("called");
    assert_eq!(output, "ok");
    let bodies = recorder.bodies();
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["arguments"], arguments);
    assert_eq!(bodies[0]["personaName"], "build");
}

fn task_resolution(arguments: &str) -> AgentTaskResolutionRequest<'_> {
    AgentTaskResolutionRequest {
        arguments,
        persona_name: "build",
        provider_id: "openai",
        model_id: "gpt-5",
    }
}

#[tokio::test]
async fn oversized_task_arguments_are_refused_without_asking_the_console() {
    let (client, recorder) = console().await;
    let arguments = arguments_of(100_001);
    let error = client
        .resolve_agent_task_plan(&user(), &task_resolution(&arguments))
        .await
        .expect_err("refused");
    assert_eq!(internal_message(error), ARGUMENTS_TOO_LARGE);
    assert!(recorder.bodies().is_empty());
}

#[tokio::test]
async fn a_task_resolution_sends_the_turn_model_and_reads_the_plan() {
    let (client, recorder) = console().await;
    let arguments = arguments_of(100_000);
    let plan = client
        .resolve_agent_task_plan(&user(), &task_resolution(&arguments))
        .await
        .expect("resolved");
    assert_eq!(
        plan,
        AgentTaskPlan {
            subagent_type: "explore".into(),
            system_prompt: "You explore.".into(),
            user_content: "[Task: Look]\n\nLook around".into(),
        }
    );
    let bodies = recorder.bodies();
    assert_eq!(bodies.len(), 1);
    assert_eq!(
        bodies[0],
        serde_json::json!({
            "arguments": arguments,
            "personaName": "build",
            "providerId": "openai",
            "modelId": "gpt-5"
        })
    );
}

#[test]
fn the_refusal_reaches_the_model_as_the_tool_failure_text() {
    let error = agent_tool_arguments_within_limit(&arguments_of(100_001))
        .err()
        .map(anyhow::Error::from);
    let message = error
        .as_ref()
        .map(crate::agent_tool_error::agent_tool_error_message);
    assert_eq!(message.as_deref(), Some(ARGUMENTS_TOO_LARGE));
}
