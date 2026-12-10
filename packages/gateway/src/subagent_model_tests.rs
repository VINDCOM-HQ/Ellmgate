use std::sync::Arc;

use tokio::sync::mpsc;
use uuid::Uuid;

use super::*;
use crate::admin::{AdminClient, AgentTaskPlan, ModelInfo, QuotaCheck};
use crate::auth_context::AuthContext;
use crate::content_dlp::outbound_history_tests::{RecordingScanner, recording_scanner_replacing};
use crate::error::{ForbiddenReason, GatewayError};
use crate::ids::{TenantId, UserId};
use crate::providers::{ChatEvent, MessageRole, ProviderError, ProviderRegistry};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::test_support::fake_admin::{FakeAdmin, RoutedProvider, Script, reply};

const TASK_ARGUMENTS: &str =
    r#"{"description":"Look","prompt":"Look around","subagent_type":"explore"}"#;

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    }
}

fn plan(user_content: &str) -> AgentTaskPlan {
    AgentTaskPlan {
        subagent_type: "explore".into(),
        system_prompt: "You explore.".into(),
        user_content: user_content.into(),
    }
}

fn admin_with(plan: Option<AgentTaskPlan>) -> FakeAdmin {
    FakeAdmin {
        task_plan: plan,
        allowed_models: Some(vec![model()]),
        ..FakeAdmin::default()
    }
}

fn auth() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn provider_replying(script: impl Fn() -> Script + Send + Sync + 'static) -> Arc<RoutedProvider> {
    Arc::new(RoutedProvider::new(move |_, _| script()))
}

fn scope_with(
    provider: &Arc<RoutedProvider>,
    scanner: Option<Arc<RecordingScanner>>,
) -> SubagentModelScope {
    let mut providers = ProviderRegistry::new();
    providers.insert("openai", provider.clone());
    SubagentModelScope {
        providers: Arc::new(providers),
        content_scanner: scanner
            .map(|scanner| scanner as Arc<dyn crate::content_dlp::ContentScanner>),
        selected: model(),
        session_id: Uuid::new_v4(),
        request_log_surface: RequestLogSurface::NativeChat,
        caller: crate::routes::chat::CallerMeta::default(),
        max_tokens: None,
    }
}

struct Run {
    result: crate::error::Result<String>,
    deltas: Vec<String>,
}

async fn run(admin: &Arc<FakeAdmin>, scope: Option<&SubagentModelScope>) -> Run {
    let shared: Arc<dyn AdminClient> = admin.clone();
    let authed = auth();
    let (delta_tx, mut delta_rx) = mpsc::unbounded_channel();
    let result = run_task(
        TaskCall {
            scope,
            admin: &shared,
            auth: &authed,
            persona_name: "build",
            arguments: TASK_ARGUMENTS,
        },
        delta_tx,
    )
    .await;
    let mut deltas = Vec::new();
    while let Ok(chunk) = delta_rx.try_recv() {
        deltas.push(chunk);
    }
    Run { result, deltas }
}

fn internal_text(error: &GatewayError) -> String {
    match error {
        GatewayError::Internal(inner) => inner.to_string(),
        other => format!("{other:?}"),
    }
}

#[tokio::test]
async fn without_a_governed_scope_the_task_fails_closed_and_nothing_is_called() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    let outcome = run(&admin, None).await;
    let error = outcome.result.expect_err("refused");
    assert_eq!(internal_text(&error), SUBAGENT_UNAVAILABLE_MESSAGE);
    assert!(
        admin
            .quota_checks
            .lock()
            .map(|c| c.is_empty())
            .unwrap_or(false)
    );
    assert!(admin.usage().is_empty());
    assert_eq!(admin.request_logs(), 0);
}

#[tokio::test]
async fn the_sub_agent_call_is_quota_checked_metered_logged_and_content_scanned() {
    let admin = Arc::new(admin_with(Some(plan(
        "[Task: Look]\n\nLook around sk-secret",
    ))));
    let provider = provider_replying(|| reply("found it", 30, 7));
    let scanner = Arc::new(recording_scanner_replacing("sk-secret", "[REDACTED]"));
    let scope = scope_with(&provider, Some(scanner.clone()));

    let outcome = run(&admin, Some(&scope)).await;

    assert_eq!(outcome.result.expect("ran"), "found it");
    assert_eq!(outcome.deltas, vec!["found it".to_string()]);
    assert!(scanner.seen().iter().any(|text| text.contains("sk-secret")));

    let sent = provider.requests();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].tools.is_none());
    assert!(sent[0].tool_choice.is_none());
    assert_eq!(sent[0].max_tokens, Some(SUBAGENT_MAX_TOKENS));
    assert_eq!(sent[0].messages[0].role, MessageRole::System);
    assert_eq!(sent[0].messages[0].content, "You explore.");
    let prompt = &sent[0].messages[1].content;
    assert!(prompt.contains("[REDACTED]") && !prompt.contains("sk-secret"));

    let policy = admin
        .policy_checks
        .lock()
        .map(|c| c.clone())
        .unwrap_or_default();
    assert_eq!(policy.len(), 1);
    assert!(policy[0].1.contains("[REDACTED]") && !policy[0].1.contains("sk-secret"));
    let quota = admin
        .quota_checks
        .lock()
        .map(|c| c.clone())
        .unwrap_or_default();
    assert_eq!(quota.len(), 1);
    assert_eq!(quota[0].1, "gpt-test");

    let usage = admin.usage();
    assert_eq!(usage.len(), 1);
    assert_eq!((usage[0].input_tokens, usage[0].output_tokens), (30, 7));
    assert_eq!(usage[0].session_id, Some(scope.session_id.to_string()));
    assert_eq!(admin.request_logs(), 1);
}

#[tokio::test]
async fn a_content_policy_denial_stops_the_sub_agent_before_the_provider() {
    let admin = Arc::new(FakeAdmin {
        deny_policy_containing: Some("forbidden topic".into()),
        ..admin_with(Some(plan("[Task: Look]\n\nforbidden topic")))
    });
    let provider = provider_replying(|| reply("never", 1, 1));
    let scope = scope_with(&provider, None);
    let error = run(&admin, Some(&scope)).await.result.expect_err("denied");
    assert!(matches!(
        error,
        GatewayError::Forbidden(ForbiddenReason::ContentPolicy)
    ));
    assert!(provider.requests().is_empty());
    assert!(admin.usage().is_empty());
}

#[tokio::test]
async fn an_exhausted_quota_stops_the_sub_agent_before_the_provider() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    if let Ok(mut script) = admin.quota_script.lock() {
        script.push_back(QuotaCheck::default());
    }
    let provider = provider_replying(|| reply("never", 1, 1));
    let scope = scope_with(&provider, None);
    let error = run(&admin, Some(&scope)).await.result.expect_err("refused");
    assert!(matches!(
        error,
        GatewayError::Forbidden(ForbiddenReason::Quota(_))
    ));
    assert!(provider.requests().is_empty());
}

#[tokio::test]
async fn a_spent_budget_stops_the_sub_agent_before_the_provider() {
    let admin = Arc::new(FakeAdmin {
        budget_denied: true,
        ..admin_with(Some(plan("[Task: Look]\n\nLook around")))
    });
    let provider = provider_replying(|| reply("never", 1, 1));
    let scope = scope_with(&provider, None);
    assert!(run(&admin, Some(&scope)).await.result.is_err());
    assert!(provider.requests().is_empty());
    assert!(admin.usage().is_empty());
}

#[tokio::test]
async fn a_model_the_caller_may_not_use_is_refused_before_the_provider() {
    let admin = Arc::new(FakeAdmin {
        allowed_models: Some(Vec::new()),
        ..admin_with(Some(plan("[Task: Look]\n\nLook around")))
    });
    let provider = provider_replying(|| reply("never", 1, 1));
    let scope = scope_with(&provider, None);
    let error = run(&admin, Some(&scope)).await.result.expect_err("refused");
    assert!(matches!(error, GatewayError::ModelNotAvailable));
    assert!(provider.requests().is_empty());
}

#[tokio::test]
async fn a_console_refusal_of_the_delegation_never_reaches_the_provider() {
    let admin = Arc::new(admin_with(None));
    let provider = provider_replying(|| reply("never", 1, 1));
    let scope = scope_with(&provider, None);
    assert!(run(&admin, Some(&scope)).await.result.is_err());
    assert!(provider.requests().is_empty());
    assert!(
        admin
            .policy_checks
            .lock()
            .map(|c| c.is_empty())
            .unwrap_or(false)
    );
}

#[tokio::test]
async fn a_failed_stream_is_metered_and_logged_and_fails_with_fixed_text() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    let provider = provider_replying(|| {
        vec![
            Ok(ChatEvent::Delta("partial ".into())),
            Err(ProviderError::Unavailable),
        ]
    });
    let scope = scope_with(&provider, None);
    let outcome = run(&admin, Some(&scope)).await;
    let error = outcome.result.expect_err("failed");
    assert_eq!(internal_text(&error), SUBAGENT_FAILED_MESSAGE);
    assert_eq!(outcome.deltas, vec!["partial ".to_string()]);
    assert_eq!(admin.usage().len(), 1);
    assert_eq!(admin.request_logs(), 1);
}

#[tokio::test]
async fn an_empty_reply_is_an_error() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    let provider = provider_replying(|| reply("   ", 3, 1));
    let scope = scope_with(&provider, None);
    let error = run(&admin, Some(&scope)).await.result.expect_err("empty");
    assert_eq!(internal_text(&error), SUBAGENT_EMPTY_MESSAGE);
}

#[test]
fn the_turn_output_bound_carries_over_to_the_sub_agent() {
    let request = subagent_request(&model(), Vec::new(), Some(512));
    assert_eq!(request.max_tokens, Some(512));
    assert!(request.tools.is_none());
}

#[test]
fn the_task_tool_runs_only_through_the_governed_sub_agent_path() {
    let source = include_str!("agent_tools.rs").replace("\r\n", "\n");
    let body = source
        .split("pub async fn call_task_tool_streaming(")
        .nth(1)
        .and_then(|rest| rest.split("\n    }\n").next())
        .unwrap_or_default();
    assert!(body.contains("crate::subagent_model::run_task("));
    assert!(body.contains("scope: self.subagent.as_ref(),"));
    assert!(!body.contains("call_agent_tool"));
    let prepare = include_str!("routes/chat/prepare.rs");
    assert!(
        prepare
            .contains("registry.enable_subagent_model(crate::subagent_model::SubagentModelScope {")
    );
}

struct StreamsThenHangs {
    events: Vec<ChatEvent>,
}

#[async_trait::async_trait]
impl crate::providers::ChatProvider for StreamsThenHangs {
    async fn chat_stream(
        &self,
        _creds: &crate::providers::Credential,
        _req: crate::providers::ChatRequest,
    ) -> std::result::Result<
        futures::stream::BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
        ProviderError,
    > {
        use futures::StreamExt;
        Ok(
            futures::stream::iter(self.events.clone().into_iter().map(Ok))
                .chain(futures::stream::pending())
                .boxed(),
        )
    }
}

fn hanging_scope(events: Vec<ChatEvent>) -> SubagentModelScope {
    let mut providers = ProviderRegistry::new();
    providers.insert("openai", Arc::new(StreamsThenHangs { events }));
    SubagentModelScope {
        providers: Arc::new(providers),
        content_scanner: None,
        selected: model(),
        session_id: Uuid::new_v4(),
        request_log_surface: RequestLogSurface::NativeChat,
        caller: crate::routes::chat::CallerMeta::default(),
        max_tokens: None,
    }
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_sub_agent_call_bills_the_usage_the_provider_reported_before_it_stalled() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    let scope = hanging_scope(vec![
        ChatEvent::Delta("streamed before the stall".into()),
        ChatEvent::Usage {
            prompt_tokens: 30,
            completion_tokens: 900,
            reasoning_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
        },
    ]);
    let outcome = run(&admin, Some(&scope)).await;
    assert_eq!(
        internal_text(&outcome.result.expect_err("timed out")),
        SUBAGENT_FAILED_MESSAGE
    );
    let usage = admin.usage();
    assert_eq!(usage.len(), 1);
    assert_eq!((usage[0].input_tokens, usage[0].output_tokens), (30, 900));
    assert_eq!(admin.request_logs(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_sub_agent_call_bills_the_text_it_streamed_when_no_usage_was_reported() {
    let admin = Arc::new(admin_with(Some(plan("[Task: Look]\n\nLook around"))));
    let scope = hanging_scope(vec![ChatEvent::Delta("word ".repeat(2_000))]);
    let outcome = run(&admin, Some(&scope)).await;
    assert!(outcome.result.is_err());
    let usage = admin.usage();
    assert_eq!(usage.len(), 1);
    assert!(
        usage[0].output_tokens >= 1_000,
        "{}",
        usage[0].output_tokens
    );
}

#[test]
fn at_most_four_sub_agent_tasks_run_at_once() {
    let budget = TaskCallBudget::new();
    let running: Vec<_> = (0..MAX_PARALLEL_TASKS)
        .map(|_| budget.admit().expect("admitted"))
        .collect();
    let refused = budget.admit().expect_err("a fifth task at once");
    assert_eq!(internal_text(&refused), SUBAGENT_TOO_MANY_AT_ONCE_MESSAGE);
    drop(running);
    assert!(budget.admit().is_ok());
}

#[test]
fn a_turn_starts_a_bounded_number_of_sub_agent_tasks() {
    let budget = TaskCallBudget::new();
    for _ in 0..MAX_TASKS_PER_TURN {
        drop(budget.admit().expect("admitted"));
    }
    let refused = budget.admit().expect_err("over the turn cap");
    assert_eq!(internal_text(&refused), SUBAGENT_TURN_LIMIT_MESSAGE);
}

#[test]
fn every_task_model_call_takes_the_callers_request_rate_limit_and_the_task_budget() {
    let source = include_str!("agent_tools.rs");
    let task = source
        .split("pub async fn call_task_tool_streaming(")
        .nth(1)
        .and_then(|body| body.split("\n    }\n").next())
        .expect("task entry point")
        .split_whitespace()
        .collect::<String>();
    let persona = task.find(".authorise_with(").expect("persona");
    let budget = task.find(".task_budget.admit()").expect("task budget");
    let limited = task.find(".check_request(").expect("request rate limit");
    let dispatched = task.find("run_task(").expect("dispatch");
    assert!(persona < budget && budget < limited && limited < dispatched);
}
