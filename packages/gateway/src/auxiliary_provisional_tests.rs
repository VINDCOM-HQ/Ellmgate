use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use uuid::Uuid;

use crate::admin::{AdminClient, ModelInfo, UsageMeasurement, UsageRecord};
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::providers::{
    ChatEvent, ChatMessage, ChatRequest, MessageRole, ProviderError, ProviderRegistry,
};
use crate::scripted_provider::{ScriptedProvider, done, usage};
use crate::web::test_admin::CountingAdmin;
use gateway_core::usage_meter::{
    AuxiliaryCall, MeteredUsage, record_reserved_auxiliary_usage, release_unopened_auxiliary_usage,
    reserve_auxiliary_usage,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn counting(budget: bool) -> Arc<CountingAdmin> {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_credential(Some("sk-test"));
    counting.serve_quota(Some(crate::admin::QuotaCheck::allowing()));
    counting.budget_active.store(budget, Ordering::SeqCst);
    counting
}

fn authed() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    }
}

fn request() -> ChatRequest {
    ChatRequest {
        model: "gpt-test".into(),
        messages: vec![ChatMessage::text(MessageRole::User, "x".repeat(400))],
        max_tokens: Some(64),
        ..ChatRequest::default()
    }
}

fn events(counting: &CountingAdmin, kind: &str) -> Vec<String> {
    counting
        .provisional
        .lock()
        .map(|events| {
            events
                .iter()
                .filter(|(event, _)| *event == kind)
                .map(|(_, key)| key.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn settlements(counting: &CountingAdmin) -> Vec<(Option<u64>, Option<u64>)> {
    counting
        .budget_settlements
        .lock()
        .map(|settled| {
            settled
                .iter()
                .map(|request| (request.input_tokens, request.output_tokens))
                .collect()
        })
        .unwrap_or_default()
}

fn recorded(counting: &CountingAdmin) -> Vec<UsageRecord> {
    counting
        .usage
        .lock()
        .map(|records| records.clone())
        .unwrap_or_default()
}

fn reported(prompt: u32, completion: u32) -> MeteredUsage {
    let mut metered = MeteredUsage::default();
    metered.observe(&ChatEvent::Usage {
        prompt_tokens: prompt,
        completion_tokens: completion,
        reasoning_tokens: None,
        cache_read_tokens: None,
        cache_write_tokens: None,
    });
    metered
}

fn call<'a>(
    authed: &'a AuthContext,
    model: &'a ModelInfo,
    request: &'a ChatRequest,
) -> AuxiliaryCall<'a> {
    AuxiliaryCall {
        authed,
        model,
        session_id: None,
        request,
        completion_chars: 12,
        failed: false,
        duration_ms: 5,
    }
}

#[tokio::test]
async fn a_reserved_auxiliary_call_finalises_under_its_provisional_key() -> TestResult {
    let counting = counting(true);
    let (authed, model, request) = (authed(), model(), request());

    let reservation =
        reserve_auxiliary_usage(counting.as_ref(), &authed, &model, None, &request).await?;
    record_reserved_auxiliary_usage(
        counting.as_ref(),
        &call(&authed, &model, &request),
        &reported(30, 4),
        &reservation,
    )
    .await?;

    let opened = events(&counting, "open");
    assert_eq!(opened, vec![reservation.provisional.key.clone()]);
    let records = recorded(&counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(opened[0].as_str()));
    assert_eq!(records[0].reservation_id, reservation.reservation_id);
    assert_eq!(settlements(&counting), vec![(Some(30), Some(4))]);
    assert_eq!(events(&counting, "settled"), opened);
    Ok(())
}

#[tokio::test]
async fn an_auxiliary_call_is_refused_when_no_provisional_entry_can_be_written() -> TestResult {
    let counting = counting(true);
    counting
        .provisional_unavailable
        .store(true, Ordering::SeqCst);
    let (authed, model, request) = (authed(), model(), request());

    let outcome = reserve_auxiliary_usage(counting.as_ref(), &authed, &model, None, &request).await;

    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    assert_eq!(settlements(&counting), vec![(Some(0), Some(0))]);
    Ok(())
}

#[tokio::test]
async fn an_auxiliary_call_that_failed_after_opening_is_charged_its_prompt_estimate() -> TestResult
{
    let counting = counting(false);
    let (authed, model, request) = (authed(), model(), request());
    let reservation =
        reserve_auxiliary_usage(counting.as_ref(), &authed, &model, None, &request).await?;
    let failed = AuxiliaryCall {
        completion_chars: 0,
        failed: true,
        ..call(&authed, &model, &request)
    };

    record_reserved_auxiliary_usage(
        counting.as_ref(),
        &failed,
        &MeteredUsage::default(),
        &reservation,
    )
    .await?;

    let records = recorded(&counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].input_tokens, 100);
    assert_eq!(records[0].output_tokens, 0);
    assert!(events(&counting, "discard").is_empty());
    Ok(())
}

#[tokio::test]
async fn a_provider_that_refused_before_processing_releases_the_reservation_at_zero() -> TestResult
{
    let counting = counting(true);
    let (authed, model, request) = (authed(), model(), request());
    let reservation =
        reserve_auxiliary_usage(counting.as_ref(), &authed, &model, None, &request).await?;

    release_unopened_auxiliary_usage(
        counting.as_ref(),
        &authed,
        &reservation,
        &ProviderError::Unauthorized,
    )
    .await;

    assert_eq!(settlements(&counting), vec![(Some(0), Some(0))]);
    assert!(recorded(&counting).is_empty());
    assert_eq!(
        events(&counting, "discard"),
        vec![reservation.provisional.key.clone()]
    );
    Ok(())
}

#[tokio::test]
async fn a_provider_that_may_have_billed_is_charged_the_prompt_estimate() -> TestResult {
    let counting = counting(true);
    let (authed, model, request) = (authed(), model(), request());
    let reservation =
        reserve_auxiliary_usage(counting.as_ref(), &authed, &model, None, &request).await?;

    release_unopened_auxiliary_usage(
        counting.as_ref(),
        &authed,
        &reservation,
        &ProviderError::Timeout,
    )
    .await;

    assert_eq!(settlements(&counting), vec![(Some(100), Some(0))]);
    let records = recorded(&counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].input_tokens, 100);
    assert_eq!(records[0].output_tokens, 0);
    assert_eq!(records[0].measurement_source, UsageMeasurement::Estimated);
    assert_eq!(
        records[0].idempotency_key(),
        Some(reservation.provisional.key.as_str())
    );
    assert!(events(&counting, "discard").is_empty());
    Ok(())
}

#[test]
fn only_ambiguous_failures_count_as_possibly_billed() {
    use crate::provisional_usage::provider_may_have_billed;
    assert!(!provider_may_have_billed(&ProviderError::BadRequest(
        "x".into()
    )));
    assert!(!provider_may_have_billed(&ProviderError::Unauthorized));
    assert!(!provider_may_have_billed(&ProviderError::RateLimited(None)));
    assert!(!provider_may_have_billed(
        &ProviderError::ContextWindowExceeded
    ));
    assert!(!provider_may_have_billed(&ProviderError::Unavailable));
    assert!(!provider_may_have_billed(&ProviderError::Upstream(
        gateway_core::providers::UpstreamFault::UnexpectedStatus(404)
    )));
    assert!(provider_may_have_billed(&ProviderError::Timeout));
    assert!(provider_may_have_billed(&ProviderError::Interrupted));
    assert!(provider_may_have_billed(&ProviderError::Parse(
        anyhow::anyhow!("bad frame")
    )));
}

async fn summarise_with(
    counting: &Arc<CountingAdmin>,
    provider: Arc<ScriptedProvider>,
) -> crate::error::Result<Option<crate::session_compaction::summary::SummaryOutcome>> {
    let mut registry = ProviderRegistry::new();
    registry.insert("openai", provider);
    let authed = authed();
    let model = model();
    let conversation = vec![ChatMessage::text(MessageRole::User, "x".repeat(400))];
    let admin: &dyn AdminClient = counting.as_ref();
    crate::session_compaction::summary::summarise(
        crate::session_compaction::summary::SummaryRequest {
            admin,
            providers: &registry,
            authed: &authed,
            session_id: Uuid::new_v4(),
            conversation_model: &model,
            compaction_model: None,
            catalogue: None,
            conversation: &conversation,
            content_tokens: 100,
            request_log_surface:
                crate::routes::chat::request_log::RequestLogSurface::SessionSummarize,
        },
    )
    .await
}

#[tokio::test]
async fn a_compaction_summary_finalises_under_its_provisional_key() -> TestResult {
    let counting = counting(true);
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        Ok(ChatEvent::Delta("summary".into())),
        usage(80, 6),
        done("stop"),
    ]]));

    let outcome = summarise_with(&counting, provider).await?;

    assert!(outcome.is_some());
    let opened = events(&counting, "open");
    assert_eq!(opened.len(), 1);
    let records = recorded(&counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(opened[0].as_str()));
    assert_eq!(settlements(&counting), vec![(Some(80), Some(6))]);
    Ok(())
}

#[tokio::test]
async fn a_compaction_provider_that_refused_releases_the_reservation_at_zero() -> TestResult {
    let counting = counting(true);
    let provider = Arc::new(ScriptedProvider::failing_open(vec![
        ProviderError::Unauthorized,
        ProviderError::Unauthorized,
    ]));

    let outcome = summarise_with(&counting, provider).await;

    assert!(outcome.is_err());
    assert!(recorded(&counting).is_empty());
    assert!(
        settlements(&counting)
            .iter()
            .all(|settled| *settled == (Some(0), Some(0)))
    );
    assert_eq!(
        events(&counting, "open").len(),
        events(&counting, "discard").len()
    );
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_compaction_provider_that_never_answers_is_cut_off_at_the_auxiliary_cap() -> TestResult {
    let counting = counting(true);
    let started = tokio::time::Instant::now();

    let outcome = summarise_with(&counting, Arc::new(ScriptedProvider::hanging_open())).await;

    assert!(outcome.is_err());
    assert!(
        started.elapsed()
            <= crate::provisional_usage::AUXILIARY_CALL_TIMEOUT * 2 + Duration::from_secs(1)
    );
    let records = recorded(&counting);
    assert!(!records.is_empty());
    assert!(
        records
            .iter()
            .all(|record| record.measurement_source == UsageMeasurement::Estimated)
    );
    Ok(())
}
