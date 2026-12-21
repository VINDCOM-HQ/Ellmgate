use std::sync::atomic::{AtomicBool, Ordering};

use async_trait::async_trait;
use futures::future::BoxFuture;
use gateway_core::content_dlp::{DlpScanContext, ScanOutcome};
use gateway_core::reply_redactor::{ReplyScan, ReplySpan};

use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::scripted_provider::{Script, ScriptedProvider, done, usage};

const SECRET: &str = concat!("AKIA", "7QX2M9PL4RT8WZ3B");
const PATTERN: &str = r"AKIA[0-9A-Z]{16}";

fn reply() -> String {
    format!("Here is the key you asked for: {SECRET} and nothing else.")
}

fn redacted() -> String {
    String::from("Here is the key you asked for: [REDACTED] and nothing else.")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Redact,
    Block,
    WholeReplyOnly,
    Broken,
}

struct GuardScanner {
    mode: Mode,
    reported: Arc<AtomicBool>,
}

impl GuardScanner {
    fn new(mode: Mode) -> Self {
        Self {
            mode,
            reported: Arc::new(AtomicBool::new(false)),
        }
    }
}

fn pattern() -> regex::Regex {
    regex::Regex::new(PATTERN).expect("pattern")
}

#[async_trait]
impl crate::content_dlp::ContentScanner for GuardScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        _ctx: &DlpScanContext,
        inbound: &str,
    ) -> Result<ScanOutcome> {
        if self.mode == Mode::Block && pattern().is_match(inbound) {
            return Err(GatewayError::BadRequest("blocked".into()));
        }
        Ok(ScanOutcome::untouched(
            pattern().replace_all(inbound, "[REDACTED]").into_owned(),
        ))
    }

    async fn reply_detector(
        &self,
        _auth: &AuthContext,
        ctx: &DlpScanContext,
    ) -> Result<Option<Box<dyn crate::content_dlp::ReplyDetector>>> {
        assert_eq!(
            ctx.surface,
            gateway_core::content_dlp::DLP_SURFACE_ASSISTANT_REPLY
        );
        assert!(ctx.request_id.is_some() && ctx.session_id.is_some());
        match self.mode {
            Mode::Redact | Mode::Block => Ok(Some(Box::new(KeyDetector {
                block: self.mode == Mode::Block,
                reported: Arc::clone(&self.reported),
            }))),
            Mode::WholeReplyOnly => Ok(None),
            Mode::Broken => Err(GatewayError::BadRequest("policy unreadable".into())),
        }
    }
}

struct KeyDetector {
    block: bool,
    reported: Arc<AtomicBool>,
}

impl crate::content_dlp::ReplyDetector for KeyDetector {
    fn holdback(&self) -> usize {
        32
    }

    fn scan(&mut self, text: &str, _window_start: usize) -> ReplyScan {
        let spans: Vec<ReplySpan> = pattern()
            .find_iter(text)
            .map(|found| ReplySpan {
                start: found.start(),
                end: found.end(),
                replacement: Some(String::from("[REDACTED]")),
                tag: 0,
            })
            .collect();
        if self.block && !spans.is_empty() {
            return ReplyScan::Block;
        }
        ReplyScan::Spans(spans)
    }

    fn commit(&mut self, _span: &ReplySpan) {}

    fn report(self: Box<Self>) -> BoxFuture<'static, ()> {
        let reported = Arc::clone(&self.reported);
        Box::pin(async move {
            reported.store(true, Ordering::SeqCst);
        })
    }
}

fn one_character_script() -> Script {
    let text = reply();
    let mut script: Script = text
        .chars()
        .map(|c| Ok(ChatEvent::Delta(c.to_string())))
        .collect();
    script.push(usage(12, 34));
    script.push(done("stop"));
    script
}

fn params_for(wire: WireMode, scanner: Option<Arc<GuardScanner>>) -> StartStreamParams {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![one_character_script()]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        wire,
    );
    let mut params = h.params;
    params.content_scanner =
        scanner.map(|scanner| scanner as Arc<dyn crate::content_dlp::ContentScanner>);
    params
}

const SETTLED: [&str; 2] = ["nothing else.", "dlp_reply_withheld"];

fn settled(body: &str) -> bool {
    SETTLED.iter().any(|marker| body.contains(marker))
}

async fn body_until(response: axum::response::Response, done: impl Fn(&str) -> bool) -> String {
    let mut frames = response.into_body().into_data_stream();
    let mut body = String::new();
    let reading = async {
        while let Some(frame) = frames.next().await {
            let bytes = frame.expect("the stream body reads");
            body.push_str(std::str::from_utf8(&bytes).expect("the stream body is UTF-8"));
            if done(&body) {
                break;
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), reading)
        .await
        .expect("the client sees the whole reply without waiting for storage");
    body
}

async fn streamed_body_until(
    wire: WireMode,
    scanner: Option<Arc<GuardScanner>>,
    done: impl Fn(&str) -> bool,
) -> String {
    let response = start_stream(params_for(wire, scanner), None)
        .await
        .expect("the stream opens");
    body_until(response, done).await
}

async fn streamed_body(wire: WireMode, scanner: Option<Arc<GuardScanner>>) -> String {
    streamed_body_until(wire, scanner, settled).await
}

async fn each_wire<F, Fut>(run: F)
where
    F: Fn(WireMode) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    futures::future::join_all(WIRES.map(run)).await;
}

async fn step(
    wire: WireMode,
    scanner: Option<Arc<GuardScanner>>,
) -> (BufferedChatOutcome, Vec<String>) {
    let (tx, mut rx) = mpsc::channel(4096);
    let outcome = start_step_stream(params_for(wire, scanner), Some(tx), true)
        .await
        .expect("the step runs");
    let mut frames = Vec::new();
    while let Ok(Ok(event)) = rx.try_recv() {
        frames.push(format!("{event:?}"));
    }
    (outcome, frames)
}

fn assert_no_fragment(wire: WireMode, body: &str) {
    for width in 4..=SECRET.len() {
        for start in 0..=SECRET.len() - width {
            let fragment = &SECRET[start..start + width];
            assert!(
                !body.contains(fragment),
                "{wire:?}: the client received the fragment {fragment:?}: {body}"
            );
        }
    }
}

const WIRES: [WireMode; 3] = [WireMode::Native, WireMode::OpenAi, WireMode::Responses];

#[tokio::test]
async fn a_secret_streamed_one_character_at_a_time_never_reaches_the_client() {
    for wire in WIRES {
        let scanner = Arc::new(GuardScanner::new(Mode::Redact));
        let body = streamed_body(wire, Some(scanner)).await;
        assert_no_fragment(wire, &body);
        assert!(body.contains("[REDACTED]"), "{wire:?}: {body}");
        assert!(body.contains("nothing else."), "{wire:?}: {body}");
    }
}

#[tokio::test]
async fn the_persisted_reply_holds_exactly_what_the_client_saw() {
    each_wire(|wire| async move {
        let scanner = Arc::new(GuardScanner::new(Mode::Redact));
        let (outcome, frames) = step(wire, Some(Arc::clone(&scanner))).await;
        assert!(matches!(outcome.outcome, AuditOutcome::Success));
        assert_eq!(outcome.text, redacted(), "{wire:?}");
        assert!(outcome.text_already_streamed, "{wire:?}");
        assert_no_fragment(wire, &frames.concat());
        for _ in 0..20 {
            if scanner.reported.load(Ordering::SeqCst) {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(
            scanner.reported.load(Ordering::SeqCst),
            "{wire:?}: the redaction counts are reported once the stream ends"
        );
    })
    .await;
}

#[tokio::test]
async fn block_mode_ends_the_stream_with_the_data_protection_refusal() {
    for wire in WIRES {
        let scanner = Arc::new(GuardScanner::new(Mode::Block));
        let body = streamed_body(wire, Some(scanner)).await;
        assert_no_fragment(wire, &body);
        assert!(body.contains("dlp_reply_withheld"), "{wire:?}: {body}");
        assert!(
            body.contains(crate::content_dlp::POLICY_WITHHELD_REPLY),
            "{wire:?}: {body}"
        );
        assert!(!body.contains("nothing else."), "{wire:?}: {body}");
        assert!(!body.contains("turn.finished"), "{wire:?}: {body}");
        assert!(!body.contains("response.completed"), "{wire:?}: {body}");
    }
}

#[tokio::test]
async fn a_blocked_reply_is_stored_as_the_withheld_notice_and_audited_as_policy_denied() {
    each_wire(|wire| async move {
        let scanner = Arc::new(GuardScanner::new(Mode::Block));
        let (outcome, frames) = step(wire, Some(scanner)).await;
        assert!(
            matches!(outcome.outcome, AuditOutcome::PolicyDenied),
            "{wire:?}"
        );
        assert!(!outcome.errored, "{wire:?}");
        assert_eq!(
            outcome.text,
            crate::content_dlp::POLICY_WITHHELD_REPLY,
            "{wire:?}"
        );
        assert_no_fragment(wire, &frames.concat());
    })
    .await;
}

#[tokio::test]
async fn a_scanner_without_a_stream_detector_holds_the_whole_reply_for_one_scan() {
    for wire in WIRES {
        let scanner = Arc::new(GuardScanner::new(Mode::WholeReplyOnly));
        let body = streamed_body(wire, Some(scanner)).await;
        assert_no_fragment(wire, &body);
        assert!(body.contains("[REDACTED]"), "{wire:?}: {body}");
    }
}

#[tokio::test]
async fn a_detector_that_cannot_start_withholds_the_reply() {
    for wire in WIRES {
        let scanner = Arc::new(GuardScanner::new(Mode::Broken));
        let body = streamed_body(wire, Some(scanner)).await;
        assert_no_fragment(wire, &body);
        assert!(body.contains("dlp_reply_withheld"), "{wire:?}: {body}");
    }
}

#[tokio::test]
async fn without_a_scanner_the_reply_streams_untouched() {
    let expected = reply().chars().count();
    for wire in WIRES {
        let body =
            streamed_body_until(wire, None, |body| body.matches("data:").count() >= expected).await;
        assert!(
            body.matches("data:").count() >= expected,
            "{wire:?}: every delta streams as it arrives: {body}"
        );
        assert!(!body.contains("[REDACTED]"), "{wire:?}: {body}");
    }
}

#[tokio::test]
async fn an_agentic_stream_that_was_withheld_ends_with_the_refusal_not_the_text() {
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let params = params_for(wire, None);
        let outcome = BufferedChatOutcome {
            assistant_message_id: None,
            reasoning: None,
            text: crate::content_dlp::POLICY_WITHHELD_REPLY.to_string(),
            tool_calls: Vec::new(),
            prompt_tokens: 1,
            completion_tokens: 1,
            cached_tokens: 0,
            reasoning_tokens: 0,
            outcome: AuditOutcome::PolicyDenied,
            errored: false,
            error_detail: None,
            provider_error: None,
            context_overflow: false,
            wire_model: String::from("openai/gpt-primary"),
            finish_reason: String::from("stop"),
            text_already_streamed: false,
            refusal_class: None,
            policy_hold: None,
        };
        let (tx, mut rx) = mpsc::channel(64);
        finish_agentic_sse(&tx, &params, &outcome, wire, false).await;
        let mut frames = Vec::new();
        while let Ok(Ok(event)) = rx.try_recv() {
            frames.push(format!("{event:?}"));
        }
        let joined = frames.concat();
        assert!(joined.contains("dlp_reply_withheld"), "{wire:?}: {joined}");
        assert!(!joined.contains("turn.finished"), "{wire:?}: {joined}");
        assert!(!joined.contains("[DONE]"), "{wire:?}: {joined}");
    }
}

fn tool_arguments() -> String {
    format!("{{\"command\":\"aws configure set aws_access_key_id {SECRET} --profile ci\"}}")
}

fn tool_call_script(streamed_deltas: bool) -> Script {
    let arguments = tool_arguments();
    let mut script: Script = Vec::new();
    if streamed_deltas {
        script.push(Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: Some(String::from("call_1")),
            name: Some(String::from("bash")),
            arguments_delta: None,
        }));
        for c in arguments.chars() {
            script.push(Ok(ChatEvent::ToolCallDelta {
                index: 0,
                id: None,
                name: None,
                arguments_delta: Some(c.to_string()),
            }));
        }
    }
    script.push(Ok(ChatEvent::ToolCall {
        id: String::from("call_1"),
        name: String::from("bash"),
        arguments,
    }));
    script.push(usage(12, 34));
    script.push(done("tool_calls"));
    script
}

fn reasoning_script() -> Script {
    let mut script: Script =
        format!("The user wants the key, which is {SECRET}, so I will refuse to print it.")
            .chars()
            .map(|c| {
                Ok(ChatEvent::Reasoning {
                    thinking: c.to_string(),
                })
            })
            .collect();
    script.push(Ok(ChatEvent::Delta(String::from(
        "I cannot share that key.",
    ))));
    script.push(usage(12, 34));
    script.push(done("stop"));
    script
}

fn params_with(
    wire: WireMode,
    scanner: Option<Arc<GuardScanner>>,
    script: Script,
) -> StartStreamParams {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![script]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        wire,
    );
    let mut params = h.params;
    params.content_scanner =
        scanner.map(|scanner| scanner as Arc<dyn crate::content_dlp::ContentScanner>);
    params
}

async fn frames_of(params: StartStreamParams) -> (BufferedChatOutcome, String) {
    let (tx, mut rx) = mpsc::channel(4096);
    let outcome = start_step_stream(params, Some(tx), true)
        .await
        .expect("the step runs");
    let mut frames = String::new();
    while let Ok(Ok(event)) = rx.try_recv() {
        frames.push_str(&format!("{event:?}"));
    }
    (outcome, frames)
}

fn client_declared_tool(kind: &str, name: &str) -> ToolDefinition {
    ToolDefinition {
        r#type: kind.to_string(),
        function: crate::providers::ToolFunction {
            name: name.to_string(),
            description: None,
            parameters: serde_json::json!({"type": "object"}),
        },
    }
}

async fn integration_tool_params(wire: WireMode, script: Script) -> StartStreamParams {
    profile_params(wire, script, Default::default(), |_| {}).await
}

async fn profile_params(
    wire: WireMode,
    script: Script,
    profile: gateway_core::admin::ClientExecutionRules,
    configure: impl FnOnce(&mut crate::test_support::fake_admin::FakeAdmin),
) -> StartStreamParams {
    let mut params = params_with(wire, None, script);
    params.db.pool().close().await;
    let tenant = params.authed.tenant();
    let user = params.authed.user();
    let key = crate::admin::ValidatedIntegrationKey {
        key_id: Uuid::new_v4(),
        tenant_id: tenant.to_string(),
        acting_user_id: user.to_string(),
        agent_registration_id: None,
        role_ids: Arc::from([]),
        label: "fixture".to_string(),
        allowed_model_ids: Arc::from([]),
        rate_limit_rpm: None,
        ip_allowlist: Arc::from([]),
        mcp_server_names: Arc::from([]),
        allow_client_declared_tools: true,
        client_execution_rules: profile,
        plant_canary_tokens: false,
    };
    let mut fake = crate::test_support::fake_admin::FakeAdmin {
        current_key: Some(key.clone()),
        allowed_models: Some(vec![params.selected.clone()]),
        client_tool_blocklist: Some(Vec::new()),
        ..Default::default()
    };
    configure(&mut fake);
    params.admin = Arc::new(fake);
    params.authed = AuthContext::integration(
        crate::auth::AuthedUser::for_test_with_client(tenant, user, "integration-fixture"),
        key,
    )
    .with_integration_digest("fixture".to_owned());
    params.tools = Some(vec![
        client_declared_tool("function", "list_items"),
        client_declared_tool("other", "wrong_kind"),
    ]);
    params
}

fn integration_tool_script(include_allowed: bool) -> Script {
    let mut script = vec![
        Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: Some("blocked_call".to_string()),
            name: Some("list_items".to_string()),
            arguments_delta: Some("blocked-arguments".to_string()),
        }),
        Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: None,
            name: Some("_unlisted".to_string()),
            arguments_delta: None,
        }),
        Ok(ChatEvent::ToolCall {
            id: "blocked_call".to_string(),
            name: "list_items_unlisted".to_string(),
            arguments: r#"{"text":"blocked-arguments"}"#.to_string(),
        }),
        crate::scripted_provider::tool_call("wrong_kind_call", "wrong_kind"),
        crate::scripted_provider::tool_call("wrong_case_call", "List_Items"),
    ];
    if include_allowed {
        script.push(crate::scripted_provider::tool_call(
            "allowed_call",
            "list_items",
        ));
    }
    script.push(Ok(ChatEvent::Delta("The requested text".to_string())));
    script.extend([usage(12, 34), done("tool_calls")]);
    script
}

#[tokio::test]
async fn client_declared_tools_authorize_only_complete_exact_function_calls() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        let params = integration_tool_params(wire, integration_tool_script(true)).await;
        let response = start_stream(params, None).await.expect("the stream opens");
        let body = body_until(response, |_| false).await;
        for forbidden in [
            "blocked_call",
            "blocked-arguments",
            "_unlisted",
            "wrong_kind_call",
            "wrong_case_call",
        ] {
            assert!(!body.contains(forbidden), "{wire:?}: {body}");
        }
        assert!(body.contains("The requested text"), "{wire:?}: {body}");
        assert!(body.contains("allowed_call"), "{wire:?}: {body}");
        if wire == WireMode::OpenAi {
            assert!(body.contains(r#""index":0"#), "{body}");
            assert!(body.contains(r#""finish_reason":"tool_calls""#), "{body}");
        } else {
            assert!(body.contains("response.completed"), "{body}");
            assert!(
                body.contains("response.function_call_arguments.delta"),
                "{body}"
            );
        }
        let params = integration_tool_params(wire, integration_tool_script(true)).await;
        let buffered = start_buffered_stream(params).await.unwrap();
        assert_eq!(buffered.tool_calls.len(), 1);
        assert_eq!(buffered.tool_calls[0].id, "allowed_call");
    }
}

#[tokio::test]
async fn client_declared_tool_refusals_preserve_text_and_respect_required_choice() {
    use gateway_core::request_options::{ToolChoice, ToolChoiceMode};

    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for declarations in [None, Some(Vec::new())] {
            let mut params = integration_tool_params(wire, integration_tool_script(true)).await;
            params.tools = declarations;
            let (outcome, frames) = frames_of(params).await;
            assert!(outcome.tool_calls.is_empty());
            assert_eq!(outcome.text, "The requested text");
            assert_eq!(outcome.finish_reason, "stop");
            assert!(!frames.contains("allowed_call"));
            assert!(!frames.contains("blocked-arguments"));
        }
        let mut disabled = integration_tool_params(wire, integration_tool_script(true)).await;
        disabled.tool_choice = Some(ToolChoice::Mode(ToolChoiceMode::None));
        assert!(
            start_buffered_stream(disabled)
                .await
                .unwrap()
                .tool_calls
                .is_empty()
        );

        for (choice, provider_calls_another_declared_tool) in [
            (ToolChoice::Mode(ToolChoiceMode::Required), false),
            (ToolChoice::named("get_item"), true),
        ] {
            let mut params = integration_tool_params(
                wire,
                integration_tool_script(provider_calls_another_declared_tool),
            )
            .await;
            params
                .tools
                .as_mut()
                .unwrap()
                .push(client_declared_tool("function", "get_item"));
            params.tool_choice = Some(choice);
            let (outcome, frames) = frames_of(params).await;
            assert!(outcome.errored);
            assert!(outcome.tool_calls.is_empty());
            assert!(!failover::primary_attempt_failed(&Ok(outcome.clone())));
            assert!(matches!(
                buffered_failure(&outcome),
                GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed)
            ));
            assert!(frames.contains("tool_not_allowed"));
            assert!(!frames.contains("blocked-arguments"));
            assert!(!frames.contains("response.completed"));
        }
    }
}

#[tokio::test]
async fn client_tool_denial_audit_failure_cannot_finish_as_a_successful_response() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        let mut params = integration_tool_params(wire, integration_tool_script(false)).await;
        params.admin = Arc::new(crate::test_support::fake_admin::FakeAdmin {
            tool_approval_audit_refused: true,
            ..Default::default()
        });
        let (outcome, frames) = frames_of(params).await;
        assert!(outcome.errored);
        assert!(outcome.tool_calls.is_empty());
        assert!(!frames.contains("blocked-arguments"));
        assert!(!frames.contains("response.completed"));
    }
}

#[tokio::test]
async fn a_secret_in_streamed_tool_call_arguments_never_reaches_the_client_or_storage() {
    each_wire(|wire| async move {
        for streamed_deltas in [true, false] {
            let scanner = Arc::new(GuardScanner::new(Mode::Redact));
            let (outcome, frames) = frames_of(params_with(
                wire,
                Some(scanner),
                tool_call_script(streamed_deltas),
            ))
            .await;
            assert_no_fragment(wire, &frames);
            assert!(frames.contains("[REDACTED]"), "{wire:?}: {frames}");
            assert_eq!(outcome.tool_calls.len(), 1, "{wire:?}");
            let stored = &outcome.tool_calls[0].function.arguments;
            assert_no_fragment(wire, stored);
            assert!(
                serde_json::from_str::<serde_json::Value>(stored).is_ok(),
                "{wire:?}: the redacted arguments stay valid JSON: {stored}"
            );
        }
    })
    .await;
}

#[tokio::test]
async fn a_blocked_tool_call_withholds_the_whole_reply() {
    each_wire(|wire| async move {
        let scanner = Arc::new(GuardScanner::new(Mode::Block));
        let (outcome, frames) =
            frames_of(params_with(wire, Some(scanner), tool_call_script(true))).await;
        assert_no_fragment(wire, &frames);
        assert!(frames.contains("dlp_reply_withheld"), "{wire:?}: {frames}");
        assert!(outcome.tool_calls.is_empty(), "{wire:?}");
        assert!(
            matches!(outcome.outcome, AuditOutcome::PolicyDenied),
            "{wire:?}"
        );
    })
    .await;
}

#[tokio::test]
async fn a_secret_in_streamed_reasoning_never_reaches_the_client() {
    each_wire(|wire| async move {
        let scanner = Arc::new(GuardScanner::new(Mode::Redact));
        let (_, frames) = frames_of(params_with(wire, Some(scanner), reasoning_script())).await;
        assert_no_fragment(wire, &frames);
        if wire != WireMode::Responses {
            assert!(frames.contains("[REDACTED]"), "{wire:?}: {frames}");
            assert!(frames.contains("refuse to print"), "{wire:?}: {frames}");
        }
    })
    .await;
}

#[tokio::test]
async fn a_non_streamed_reply_redacts_tool_call_arguments_too() {
    let scanner = Arc::new(GuardScanner::new(Mode::Redact));
    let outcome = start_buffered_stream(params_with(
        WireMode::OpenAi,
        Some(scanner),
        tool_call_script(false),
    ))
    .await
    .expect("buffered");
    assert_eq!(outcome.tool_calls.len(), 1);
    let stored = &outcome.tool_calls[0].function.arguments;
    assert_no_fragment(WireMode::OpenAi, stored);
    assert!(stored.contains("[REDACTED]"), "{stored}");
    assert!(serde_json::from_str::<serde_json::Value>(stored).is_ok());
}

#[tokio::test]
async fn a_non_streamed_reply_with_a_blocked_tool_call_is_withheld() {
    let scanner = Arc::new(GuardScanner::new(Mode::Block));
    let outcome = start_buffered_stream(params_with(
        WireMode::OpenAi,
        Some(scanner),
        tool_call_script(false),
    ))
    .await
    .expect("buffered");
    assert!(outcome.tool_calls.is_empty());
    assert_eq!(outcome.text, crate::content_dlp::POLICY_WITHHELD_REPLY);
}

#[tokio::test]
async fn buffered_reasoning_is_returned_only_after_the_same_dlp_screening_as_streamed_reasoning() {
    let scanner = Arc::new(GuardScanner::new(Mode::Redact));
    let outcome = start_buffered_stream(params_with(
        WireMode::OpenAi,
        Some(scanner),
        reasoning_script(),
    ))
    .await
    .expect("buffered");
    let reasoning = outcome
        .reasoning
        .as_ref()
        .expect("reasoning preserved")
        .as_str();
    assert_no_fragment(WireMode::OpenAi, reasoning);
    assert!(reasoning.contains("[REDACTED]"));
    assert!(reasoning.contains("refuse to print"));
    let meta = compat::OpenAiChunkMeta::new(Uuid::new_v4(), "fixture".into());
    let response = serde_json::to_value(compat::openai_chat_completion(
        &meta,
        &outcome.text,
        Some(reasoning),
        &outcome.tool_calls,
        &outcome.wire_usage(),
        "stop",
    ))
    .unwrap();
    assert_eq!(
        response["choices"][0]["message"]["reasoning_content"],
        reasoning
    );
}

#[tokio::test]
async fn blocked_buffered_reasoning_never_becomes_replay_history() {
    let scanner = Arc::new(GuardScanner::new(Mode::Block));
    let outcome = start_buffered_stream(params_with(
        WireMode::OpenAi,
        Some(scanner),
        reasoning_script(),
    ))
    .await
    .expect("buffered");
    assert!(outcome.reasoning.is_none());
    assert!(matches!(outcome.outcome, AuditOutcome::PolicyDenied));
}

#[tokio::test]
async fn reasoning_with_only_denied_client_calls_is_an_explicit_refusal() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for text in ["", "  "] {
            let script = || {
                vec![
                    Ok(ChatEvent::Reasoning {
                        thinking: "synthetic planning".to_owned(),
                    }),
                    crate::scripted_provider::tool_call("blocked_call", "unlisted_tool"),
                    Ok(ChatEvent::Delta(text.to_owned())),
                    usage(12, 34),
                    done("tool_calls"),
                ]
            };
            let params = integration_tool_params(wire, script()).await;
            let response = start_stream(params, None).await.unwrap();
            let body = body_until(response, |_| false).await;
            assert!(body.contains(gateway_core::error::TOOL_NOT_ALLOWED_CODE));
            assert!(!body.contains("blocked_call"));
            assert!(!body.contains("unlisted_tool"));
            assert!(!body.contains(r#""finish_reason":"stop""#));
            assert!(!body.contains("response.completed"));
            let params = integration_tool_params(wire, script()).await;
            let outcome = start_buffered_stream(params).await.unwrap();
            assert!(outcome.errored);
            assert!(matches!(outcome.outcome, AuditOutcome::PolicyDenied));
            assert!(outcome.tool_calls.is_empty());
            assert!(outcome.reasoning.is_none());
            assert_eq!(
                outcome.refusal_class.as_deref(),
                Some(gateway_core::error::TOOL_NOT_ALLOWED_CODE)
            );
        }
    }
}

#[tokio::test]
async fn reasoning_then_visible_answer_survives_a_denied_client_call() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        let script = || {
            vec![
                Ok(ChatEvent::Reasoning {
                    thinking: "synthetic planning".to_owned(),
                }),
                crate::scripted_provider::tool_call("blocked_call", "unlisted_tool"),
                Ok(ChatEvent::Delta("A permitted answer.".to_owned())),
                usage(12, 34),
                done("tool_calls"),
            ]
        };
        let params = integration_tool_params(wire, script()).await;
        let response = start_stream(params, None).await.unwrap();
        let body = body_until(response, |_| false).await;
        assert!(body.contains("A permitted answer."));
        assert!(!body.contains("blocked_call"));
        assert!(!body.contains(gateway_core::error::TOOL_NOT_ALLOWED_CODE));
        let params = integration_tool_params(wire, script()).await;
        let outcome = start_buffered_stream(params).await.unwrap();
        assert!(!outcome.errored);
        assert!(matches!(outcome.outcome, AuditOutcome::Success));
        assert_eq!(outcome.text, "A permitted answer.");
        assert_eq!(outcome.finish_reason, "stop");
    }
}

#[tokio::test]
async fn client_blocklist_filters_requests_and_keeps_unblocked_calls_on_every_response_path() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for buffered in [false, true] {
            let script = vec![
                crate::scripted_provider::tool_call("read_call", "read"),
                crate::scripted_provider::tool_call("write_call", "write"),
                usage(12, 34),
                done("tool_calls"),
            ];
            let mut params = integration_tool_params(wire, script).await;
            let admin: Arc<dyn AdminClient> =
                Arc::new(crate::test_support::fake_admin::FakeAdmin {
                    client_tool_blocklist: Some(vec!["write".to_owned()]),
                    ..Default::default()
                });
            let mut body: ChatCompletionBody = serde_json::from_value(serde_json::json!({
                "session_id": Uuid::new_v4(), "model": "fixture", "messages": [],
                "tools": [client_declared_tool("function", "read"), client_declared_tool("function", "write")],
                "tool_choice": "auto"
            })).unwrap();
            crate::routes::chat::pre_dispatch_gates::filter_integration_client_tools(
                &admin,
                &params.authed,
                Uuid::new_v4(),
                &mut body,
            )
            .await
            .unwrap();
            assert_eq!(body.tools.as_ref().unwrap().len(), 1);
            params.tools = body.tools;
            params.tool_choice = body.tool_choice;
            if buffered {
                let outcome = start_buffered_stream(params).await.unwrap();
                assert!(!outcome.errored);
                assert_eq!(outcome.tool_calls.len(), 1);
                assert_eq!(outcome.tool_calls[0].id, "read_call");
                assert_eq!(outcome.finish_reason, "tool_calls");
            } else {
                let response = start_stream(params, None).await.unwrap();
                let frames = body_until(response, |_| false).await;
                assert!(frames.contains("read_call"));
                assert!(!frames.contains("write_call"));
            }
        }
    }
}

#[path = "client_execution_tests.rs"]
mod client_execution_tests;
