use std::collections::HashSet;

use super::*;
use crate::scripted_provider::{Script, ScriptedProvider, done, tool_call, usage};
use crate::web::test_admin::CountingAdmin;

pub(super) struct Harness {
    pub counting: Arc<CountingAdmin>,
    pub params: StartStreamParams,
}

fn model(provider: &str, model: &str) -> ModelInfo {
    ModelInfo {
        provider_id: provider.into(),
        model_id: model.into(),
    }
}

pub(super) fn harness(
    providers: Vec<(&'static str, Arc<ScriptedProvider>)>,
    advisor: Arc<dyn AdvisorEvaluator>,
    advisor_entitled: bool,
    wire_mode: WireMode,
) -> Harness {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_credential(Some("sk-test"));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let mut registry = ProviderRegistry::new();
    for (id, provider) in providers {
        registry.insert(id, provider);
    }
    let authed = AuthContext::oidc(crate::auth::AuthedUser::for_test_with_client(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
        "ellmgate-engine",
    ))
    .with_client_type(Some("tui"));
    let params = StartStreamParams {
        authed,
        db: Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
            .expect("lazy pool"),
        kek: Arc::new(
            RootKek::from_secret(&secrecy::SecretString::from("x".repeat(32))).expect("kek"),
        ),
        admin,
        providers: Arc::new(registry),
        advisor,
        advisor_entitled,
        observability_entitled: false,
        chat_audit_enabled: false,
        reply_masker: None,
        inbound_redactions: 0,
        content_scanner: None,
        session_id: Uuid::new_v4(),
        selected: model("openai", "gpt-primary"),
        history: vec![ChatMessage::text(
            MessageRole::User,
            "list the files".into(),
        )],
        temperature: None,
        max_tokens: Some(256),
        user_message_id: None,
        request_id: Uuid::now_v7(),
        caller: CallerMeta {
            include_assistant_message_id: false,
            ip: None,
            user_agent: None,
            trace: None,
        },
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
        wire_mode,
        stream_include_usage: false,
        responses_echo: Default::default(),
        request_log_surface: super::request_log::RequestLogSurface::for_wire(wire_mode, true),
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
    };
    Harness { counting, params }
}

fn recorded(counting: &CountingAdmin) -> Vec<crate::admin::UsageRecord> {
    counting.usage.lock().expect("usage lock").clone()
}

fn tool_step(index: u32) -> Script {
    vec![
        tool_call(&format!("call_{index}"), "read"),
        usage(100 + index, 10),
        done("tool_calls"),
    ]
}

#[tokio::test]
async fn accounting_failure_is_terminal_and_never_replays_a_paid_provider_call() {
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
            usage(17, 9),
            done("stop"),
        ]]));
        let h = harness(
            vec![("openai", provider.clone())],
            Arc::new(crate::advisor::NoOpAdvisor),
            false,
            wire,
        );
        h.counting
            .usage_unavailable
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let (tx, mut rx) = mpsc::channel(64);
        let result = start_step_stream(h.params, Some(tx), true).await;
        assert!(!failover::primary_attempt_failed(&result));
        let outcome = result.expect("accounting outcome");
        assert!(outcome.errored);
        assert_eq!(
            outcome.error_detail.as_deref(),
            Some(streaming::ACCOUNTING_FAILURE_MESSAGE)
        );
        let mut frames = Vec::new();
        while let Some(event) = rx.recv().await {
            frames.push(format!("{:?}", event.unwrap()));
        }
        let wire = frames.join("\n");
        assert!(
            wire.contains(streaming::ACCOUNTING_FAILURE_MESSAGE),
            "{wire}"
        );
        assert!(!wire.contains("[DONE]"), "{wire}");
        assert!(!wire.contains("response.completed"), "{wire}");
        assert!(!wire.contains("event: turn.finished"), "{wire}");
        assert_eq!(provider.calls(), 1);
    }
}

#[tokio::test]
async fn cache_write_only_report_is_preserved_without_inflating_ledger_input() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        Ok(ChatEvent::Usage {
            prompt_tokens: 0,
            completion_tokens: 0,
            reasoning_tokens: None,
            cache_read_tokens: Some(0),
            cache_write_tokens: Some(400),
        }),
        done("stop"),
    ]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting
        .budget_active
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let outcome = start_step_stream(h.params, None, true).await.expect("step");
    assert!(!outcome.errored);
    let records = recorded(&h.counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].input_tokens, 0);
    assert_eq!(records[0].cache_write_tokens, 400);
    assert_eq!(
        records[0].measurement_source,
        crate::admin::UsageMeasurement::Reported
    );
    let settlements = h.counting.budget_settlements.lock().unwrap();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].input_tokens, Some(400));
    assert_eq!(
        Some(settlements[0].reservation_id),
        records[0].reservation_id
    );
}

#[tokio::test(start_paused = true)]
async fn a_reserved_unknown_attempt_cannot_be_retried_under_the_same_hold() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![
        vec![Err(ProviderError::Unavailable)],
        vec![usage(50, 5), done("stop")],
    ]));
    let h = harness(
        vec![("openai", provider.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting
        .budget_active
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let outcome = start_step_stream(h.params, None, true).await.expect("step");
    assert!(outcome.errored);
    assert_eq!(provider.calls(), 1);
    let settlements = h.counting.budget_settlements.lock().unwrap();
    assert_eq!(settlements.len(), 1);
    assert!(settlements[0].input_tokens.is_some_and(|tokens| tokens > 0));
    assert_eq!(settlements[0].output_tokens, Some(0));
}

#[tokio::test]
async fn an_n_step_tool_turn_posts_n_records_with_n_distinct_keys() {
    const STEPS: u32 = 4;
    let mut scripts: Vec<Script> = (0..STEPS - 1).map(tool_step).collect();
    scripts.push(vec![usage(500, 40), done("stop")]);
    let provider = Arc::new(ScriptedProvider::with_scripts(scripts));
    let h = harness(
        vec![("openai", provider.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );

    let mut history = h.params.history.clone();
    for _ in 0..STEPS {
        let mut step = h.params.clone();
        step.history = history.clone();
        let outcome = start_step_stream(step, None, true).await.expect("step");
        history.push(ChatMessage {
            reasoning: None,
            role: MessageRole::Assistant,
            content: outcome.text.clone(),
            tool_calls: Some(outcome.tool_calls.clone()),
            tool_call_id: None,
            attachments: Vec::new(),
        });
    }

    let records = recorded(&h.counting);
    assert_eq!(provider.calls(), STEPS as usize);
    assert_eq!(records.len(), STEPS as usize);
    let keys: HashSet<String> = records
        .iter()
        .map(|record| record.idempotency_key().expect("keyed").to_string())
        .collect();
    assert_eq!(keys.len(), STEPS as usize);
    let turn = h.params.request_id.to_string();
    assert!(
        records
            .iter()
            .all(|record| record.request_id.as_deref() == Some(turn.as_str()))
    );
    assert!(!keys.contains(&turn));
    assert!(
        records
            .iter()
            .all(|record| record.client_type.as_deref() == Some("tui"))
    );
    assert!(
        records
            .iter()
            .all(|record| record.client_id.as_deref() == Some("ellmgate-engine"))
    );
    let inputs: Vec<u32> = records.iter().map(|record| record.input_tokens).collect();
    assert_eq!(inputs, vec![100, 101, 102, 500]);
}

async fn run_failover(
    primary_script: Script,
) -> (Vec<crate::admin::UsageRecord>, StartStreamParams) {
    let primary = Arc::new(ScriptedProvider::with_scripts(vec![primary_script]));
    let fallback = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(321, 54),
        done("stop"),
    ]]));
    let h = harness(
        vec![("openai", primary), ("anthropic", fallback.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    let buffered = start_buffered_stream(h.params.clone()).await;
    assert!(failover::primary_attempt_failed(&buffered));
    let mut fallback_params = h.params.clone();
    fallback_params.selected = model("anthropic", "claude-fallback");
    let outcome = start_buffered_stream(fallback_params)
        .await
        .expect("fallback");
    assert!(!outcome.errored);
    assert_eq!(fallback.calls(), 1);
    (recorded(&h.counting), h.params)
}

#[tokio::test]
async fn failover_posts_two_distinct_keys_and_the_fallback_records_its_real_tokens() {
    let (records, params) = run_failover(vec![
        usage(77, 0),
        Err(ProviderError::Upstream(
            gateway_core::providers::UpstreamFault::ReportedFailure,
        )),
    ])
    .await;
    assert_eq!(records.len(), 2);
    assert_ne!(records[0].idempotency_key(), records[1].idempotency_key());
    assert_eq!(records[0].provider_id, "openai");
    assert_eq!(records[0].input_tokens, 77);
    assert_eq!(records[1].provider_id, "anthropic");
    assert_eq!(records[1].model_id, "claude-fallback");
    assert_eq!(records[1].input_tokens, 321);
    assert_eq!(records[1].output_tokens, 54);
    let turn = params.request_id.to_string();
    assert!(
        records
            .iter()
            .all(|record| record.request_id.as_deref() == Some(turn.as_str()))
    );
}

#[tokio::test]
async fn a_failed_primary_with_no_output_is_charged_its_prompt_estimate() {
    let (records, _) = run_failover(vec![Err(ProviderError::Upstream(
        gateway_core::providers::UpstreamFault::ReportedFailure,
    ))])
    .await;
    assert_eq!(records.len(), 2);
    assert_eq!(records[0].output_tokens, 0);
    assert_eq!(
        records[0].measurement_source,
        crate::admin::UsageMeasurement::Estimated
    );
    assert_eq!(records[1].provider_id, "anthropic");
    assert_eq!(records[1].input_tokens, 321);
    assert!(
        records
            .iter()
            .all(|record| record.input_tokens > 0 || record.output_tokens > 0)
    );
}

#[tokio::test]
async fn a_disconnect_estimate_counts_streamed_reasoning() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        Ok(ChatEvent::Reasoning {
            thinking: "t".repeat(400),
        }),
        done("stop"),
    ]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    start_buffered_stream(h.params.clone())
        .await
        .expect("stream");
    let records = recorded(&h.counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].output_tokens, 100);
}
