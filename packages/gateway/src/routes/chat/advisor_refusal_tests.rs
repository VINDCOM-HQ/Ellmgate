use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use axum::http::StatusCode;
use gateway_core::advisor::{
    ADVISOR_BLOCKED, ADVISOR_BLOCKED_CODE, ADVISOR_BLOCKED_MESSAGE, ADVISOR_UNAVAILABLE,
};
use gateway_core::error_family::ErrorFamily;
use uuid::Uuid;

use super::{AdvisorReview, advise_tool_calls, advisor_refusal};
use crate::admin::{AdminClient, AuditOutcome, ModelInfo};
use crate::advisor::AdvisorEvaluator;
use crate::auth_context::AuthContext;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::providers::{ChatEvent, ChatMessage, MessageRole, ProviderRegistry};
use crate::routes::chat::{CallerMeta, StartStreamParams, start_buffered_stream};
use crate::routes::compat::WireMode;
use crate::scripted_provider::{ScriptedProvider, done, usage};
use crate::web::test_admin::CountingAdmin;

const ADVICE: &str = "WARNING: this deletes the whole filesystem";
const DANGER: &str = "rm -rf / --no-preserve-root";

struct ScriptedAdvisor {
    verdict: fn() -> Result<()>,
    calls: AtomicUsize,
}

impl ScriptedAdvisor {
    fn new(verdict: fn() -> Result<()>) -> Arc<Self> {
        Arc::new(Self {
            verdict,
            calls: AtomicUsize::new(0),
        })
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl AdvisorEvaluator for ScriptedAdvisor {
    async fn evaluate(&self, _auth: &AuthContext, _tool: &str, _arguments: &str) -> Result<()> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        (self.verdict)()
    }
}

fn blocks_with_advice() -> Result<()> {
    Err(GatewayError::BadRequest(ADVICE.into()))
}

fn blocks_with_the_refusal() -> Result<()> {
    Err(GatewayError::Refused(ADVISOR_BLOCKED))
}

fn allows() -> Result<()> {
    Ok(())
}

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-primary".into(),
    }
}

fn destructive_call() -> crate::scripted_provider::Script {
    vec![
        Ok(ChatEvent::ToolCall {
            id: "call_1".into(),
            name: "bash".into(),
            arguments: format!("{{\"command\":\"{DANGER}\"}}"),
        }),
        usage(40, 12),
        done("tool_calls"),
    ]
}

fn params(
    provider: Arc<ScriptedProvider>,
    advisor: Arc<dyn AdvisorEvaluator>,
) -> StartStreamParams {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_credential(Some("sk-test"));
    let admin: Arc<dyn AdminClient> = counting;
    let mut registry = ProviderRegistry::new();
    registry.insert("openai", provider);
    StartStreamParams {
        authed: AuthContext::for_test(
            crate::ids::TenantId::new(Uuid::new_v4()),
            crate::ids::UserId::new(Uuid::new_v4()),
        ),
        db: Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
            .expect("lazy pool"),
        kek: Arc::new(
            RootKek::from_secret(&secrecy::SecretString::from("x".repeat(32))).expect("kek"),
        ),
        admin,
        providers: Arc::new(registry),
        advisor,
        advisor_entitled: true,
        observability_entitled: false,
        chat_audit_enabled: false,
        reply_masker: None,
        inbound_redactions: 0,
        content_scanner: None,
        session_id: Uuid::new_v4(),
        selected: model(),
        history: vec![ChatMessage::text(
            MessageRole::User,
            format!("run {DANGER}"),
        )],
        temperature: None,
        max_tokens: Some(256),
        user_message_id: None,
        request_id: Uuid::now_v7(),
        caller: CallerMeta::default(),
        usage_persona: None,
        attachments_omitted: 0,
        tools_unavailable: false,
        attachment_count: 0,
        attachment_bytes: 0,
        tools: None,
        tool_choice: None,
        top_p: None,
        store: None,
        reasoning_effort: None,
        reasoning_model: None,
        thinking_budget: None,
        user_content: None,
        is_first_user_turn: false,
        title_model: None,
        wire_mode: WireMode::OpenAi,
        stream_include_usage: false,
        responses_echo: Default::default(),
        request_log_surface: super::request_log::RequestLogSurface::ChatNonstream,
        response_format: None,
        stop: None,
        presence_penalty: None,
        frequency_penalty: None,
        seed: None,
        wire_user_hash: None,
        agent_tool_registry: None,
        wiki: None,
        wiki_participation: crate::wiki_seam::WikiParticipation {
            persona_permits: true,
            declined: false,
        },
        wiki_injected: Vec::new(),
        wiki_retrieval_query: None,
        wiki_retrieval_audit_id: None,
        evidence_files: Vec::new(),
        prose_cleanup: None,
        organisation_policy: None,
        reply_persona_name: None,
        compacted: false,
        lifecycle: crate::lifecycle::Lifecycle::new(),
    }
}

async fn body_text(response: axum::response::Response) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    String::from_utf8_lossy(&bytes).into_owned()
}

fn code_header(response: &axum::response::Response) -> Option<String> {
    response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[tokio::test]
async fn a_blocked_buffered_reply_is_recorded_as_the_advisor_refusal_and_never_fails_over() {
    for verdict in [blocks_with_advice, blocks_with_the_refusal] {
        let provider = Arc::new(ScriptedProvider::with_scripts(vec![destructive_call()]));
        let advisor = ScriptedAdvisor::new(verdict);
        let review = AdvisorReview::default();
        let watched = review.watch(params(provider.clone(), advisor.clone()));
        let buffered = start_buffered_stream(watched).await;
        let outcome = buffered.as_ref().expect("buffered outcome");
        assert!(outcome.tool_calls.is_empty());
        assert!(matches!(outcome.outcome, AuditOutcome::PolicyDenied));
        assert!(!super::super::failover::primary_attempt_failed(&buffered));
        assert!(review.refused(), "the route must skip failover");
        assert_eq!(advisor.calls(), 1);
        assert_eq!(provider.calls(), 1);
        let refusal = review.take_refusal().expect("the recorded refusal");
        assert_eq!(refusal.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(refusal.house_code(), ADVISOR_BLOCKED_CODE);
        assert!(review.take_refusal().is_none());
    }
}

#[tokio::test]
async fn an_allowed_buffered_reply_records_no_refusal() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![destructive_call()]));
    let advisor = ScriptedAdvisor::new(allows);
    let review = AdvisorReview::default();
    let outcome = start_buffered_stream(review.watch(params(provider, advisor.clone())))
        .await
        .expect("buffered outcome");
    assert_eq!(outcome.tool_calls.len(), 1);
    assert_eq!(advisor.calls(), 1);
    assert!(!review.refused());
    assert!(review.take_refusal().is_none());
}

#[tokio::test]
async fn the_refusal_answers_a_coded_client_error_without_the_advice() {
    let refusal = advisor_refusal(&GatewayError::BadRequest(ADVICE.into()));
    for family in [ErrorFamily::OpenAi, ErrorFamily::House] {
        let response = advisor_refusal(&refusal).into_response_for(family);
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(!response.status().is_server_error());
        assert_eq!(
            code_header(&response).as_deref(),
            Some(ADVISOR_BLOCKED_CODE)
        );
        assert!(
            response
                .headers()
                .get(axum::http::header::RETRY_AFTER)
                .is_none()
        );
        let body = body_text(response).await;
        assert!(body.contains(ADVISOR_BLOCKED_CODE), "{family:?}: {body}");
        assert!(body.contains(ADVISOR_BLOCKED_MESSAGE), "{family:?}: {body}");
        assert!(!body.contains("WARNING"), "{family:?}: {body}");
        assert!(!body.contains("rm -rf"), "{family:?}: {body}");
    }
}

#[test]
fn an_unreviewable_call_stays_a_retryable_outage_and_quota_stays_quota() {
    let unavailable = advisor_refusal(&GatewayError::Refused(ADVISOR_UNAVAILABLE));
    assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(unavailable.retry_after_seconds().is_some());
    let quota = advisor_refusal(&GatewayError::Forbidden(ForbiddenReason::Quota(
        crate::quota::QuotaDenial::default(),
    )));
    assert_eq!(quota.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(quota.house_code(), crate::quota::QUOTA_EXCEEDED_CODE);
    let other = advisor_refusal(&GatewayError::Internal(anyhow::anyhow!("model said no")));
    assert_eq!(other.house_code(), ADVISOR_BLOCKED_CODE);
}

#[tokio::test]
async fn the_post_reply_review_answers_the_typed_refusal() {
    let advisor = ScriptedAdvisor::new(blocks_with_advice);
    let call = crate::providers::ToolCall {
        id: "call_1".into(),
        r#type: "function".into(),
        function: crate::providers::ToolCallFunction {
            name: "bash".into(),
            arguments: format!("{{\"command\":\"{DANGER}\"}}"),
        },
    };
    let refused = advise_tool_calls(
        advisor.as_ref(),
        true,
        &AuthContext::for_test(
            crate::ids::TenantId::new(Uuid::new_v4()),
            crate::ids::UserId::new(Uuid::new_v4()),
        ),
        &[call],
    )
    .await
    .expect_err("blocked");
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused.house_code(), ADVISOR_BLOCKED_CODE);
}

fn route_region<'a>(source: &'a str, start: &str) -> &'a str {
    source.split(start).nth(1).unwrap_or_default()
}

#[test]
fn every_buffered_route_answers_the_recorded_refusal_before_failover_or_a_500() {
    let chat = include_str!("mod.rs").replace("\r\n", "\n");
    let responses = include_str!("../responses.rs").replace("\r\n", "\n");
    for (name, source, region_start) in [
        (
            "chat",
            chat.as_str(),
            "let ns_advisor = stream_params.advisor.clone();",
        ),
        (
            "responses",
            responses.as_str(),
            "let ns_advisor = stream_params.advisor.clone();",
        ),
    ] {
        let region = route_region(source, region_start);
        let refusal = region
            .find("advisor_review.take_refusal()")
            .unwrap_or_else(|| panic!("{name} must answer the recorded refusal"));
        let outcome = region
            .find("let outcome = buffered?;")
            .unwrap_or_else(|| panic!("{name} buffered outcome"));
        assert!(refusal < outcome, "{name} answers the refusal first");
        assert!(
            region.contains("primary_attempt_failed(&buffered) && !advisor_review.refused()"),
            "{name} must not fail over after a policy refusal"
        );
        assert!(
            source.contains("advisor_review.watch("),
            "{name} must watch the advisor"
        );
    }
    let agentic = route_region(&chat, "if stream_params.agent_tool_registry.is_some() {");
    assert!(agentic.contains("advisor_review.take_refusal()"));
}
