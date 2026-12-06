use super::*;
use crate::providers::ProviderError;

fn stream_of(
    events: Vec<std::result::Result<ChatEvent, ProviderError>>,
) -> std::pin::Pin<
    Box<dyn futures::Stream<Item = std::result::Result<ChatEvent, ProviderError>> + Send>,
> {
    Box::pin(futures::stream::iter(events))
}

#[tokio::test]
async fn title_collection_captures_text_and_the_usage_frame() {
    let collected = collect_stream_text(stream_of(vec![
        Ok(ChatEvent::Delta("Fix ".into())),
        Ok(ChatEvent::Delta("login".into())),
        Ok(ChatEvent::Usage {
            prompt_tokens: 120,
            completion_tokens: 4,
            reasoning_tokens: None,
            cache_read_tokens: Some(64),
            cache_write_tokens: None,
        }),
        Ok(ChatEvent::Done {
            finish_reason: "stop".into(),
        }),
    ]))
    .await;
    assert_eq!(collected.text, "Fix login");
    assert!(collected.usage.reported);
    assert_eq!(collected.usage.prompt_tokens, 120);
    assert_eq!(collected.usage.cache_read_tokens, 64);
    assert!(!collected.failed);
}

#[tokio::test]
async fn title_collection_flags_a_mid_stream_failure_but_keeps_partial_output() {
    let collected = collect_stream_text(stream_of(vec![
        Ok(ChatEvent::Delta("Partial".into())),
        Err(ProviderError::Upstream(
            gateway_core::providers::UpstreamFault::ReportedFailure,
        )),
    ]))
    .await;
    assert!(collected.failed);
    assert_eq!(collected.text, "Partial");
    assert!(!collected.usage.reported);
}

#[test]
fn title_generation_meters_through_the_shared_auxiliary_recorder() {
    let source = include_str!("session_title.rs");
    let start = source.find("async fn generate_title_llm(").expect("fn");
    let body = &source[start..];
    let end = body.find("\n}\n").expect("end");
    let body = &body[..end];
    assert!(body.contains("usage_meter::record_reserved_auxiliary_usage("));
    assert!(body.contains("\"session_title\""));
    assert!(body.contains("session_id: Some(ctx.session_id)"));
}

async fn title_with_quota(quota: Option<crate::admin::QuotaCheck>) -> (Option<String>, usize) {
    use crate::web::test_admin::CountingAdmin;
    let counting = CountingAdmin::serving(None);
    counting.serve_credential(Some("sk-test"));
    counting.serve_quota(quota);
    let admin: Arc<dyn AdminClient> = Arc::new(counting);
    let provider = Arc::new(crate::scripted_provider::ScriptedProvider::with_scripts(
        vec![vec![
            Ok(ChatEvent::Delta("Fix login".into())),
            crate::scripted_provider::usage(20, 3),
            crate::scripted_provider::done("stop"),
        ]],
    ));
    let mut registry = ProviderRegistry::new();
    registry.insert("openai", provider.clone());
    let providers = Arc::new(registry);
    let db = crate::db::Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .expect("lazy pool");
    let kek = Arc::new(
        RootKek::from_secret(&secrecy::SecretString::from("x".repeat(32))).expect("root kek"),
    );
    let authed = AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    );
    let model = ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    };
    let ctx = EnsureTitleCtx {
        db: &db,
        kek: &kek,
        admin: &admin,
        providers: &providers,
        authed: &authed,
        session_id: Uuid::new_v4(),
        chat_model: &model,
        title_model: None,
    };
    let language = TurnLanguagePolicy::default();
    let title = generate_title_llm(&ctx, "please fix the login bug", &language)
        .await
        .expect("title call");
    (title, provider.calls())
}

#[tokio::test]
async fn an_over_quota_user_never_triggers_a_title_model_call() {
    let denied: crate::admin::QuotaCheck =
        serde_json::from_value(serde_json::json!({ "allowed": false })).expect("quota");
    let (title, calls) = title_with_quota(Some(denied)).await;
    assert_eq!(title, None);
    assert_eq!(calls, 0);
}

#[tokio::test]
async fn an_unknown_quota_state_also_skips_the_title_model_call() {
    let (title, calls) = title_with_quota(None).await;
    assert_eq!(title, None);
    assert_eq!(calls, 0);
}

#[tokio::test]
async fn an_allowed_user_gets_a_generated_title() {
    let (title, calls) = title_with_quota(Some(crate::admin::QuotaCheck::allowing())).await;
    assert_eq!(title.as_deref(), Some("Fix login"));
    assert_eq!(calls, 1);
}

async fn title_through(
    provider: Arc<crate::scripted_provider::ScriptedProvider>,
) -> (
    Arc<crate::web::test_admin::CountingAdmin>,
    crate::error::Result<Option<String>>,
) {
    use crate::web::test_admin::CountingAdmin;
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_credential(Some("sk-test"));
    counting.serve_quota(Some(crate::admin::QuotaCheck::allowing()));
    counting
        .budget_active
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let admin: Arc<dyn AdminClient> = counting.clone();
    let mut registry = ProviderRegistry::new();
    registry.insert("openai", provider);
    let providers = Arc::new(registry);
    let db = crate::db::Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .expect("lazy pool");
    let kek = Arc::new(
        RootKek::from_secret(&secrecy::SecretString::from("x".repeat(32))).expect("root kek"),
    );
    let authed = AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    );
    let model = ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    };
    let ctx = EnsureTitleCtx {
        db: &db,
        kek: &kek,
        admin: &admin,
        providers: &providers,
        authed: &authed,
        session_id: Uuid::new_v4(),
        chat_model: &model,
        title_model: None,
    };
    let language = TurnLanguagePolicy::default();
    let title = generate_title_llm(&ctx, "please fix the login bug", &language).await;
    (counting, title)
}

fn provisional_of(counting: &crate::web::test_admin::CountingAdmin, kind: &str) -> Vec<String> {
    counting
        .provisional
        .lock()
        .unwrap()
        .iter()
        .filter(|(event, _)| *event == kind)
        .map(|(_, key)| key.clone())
        .collect()
}

#[tokio::test]
async fn a_title_call_finalises_under_its_provisional_key() {
    let provider = Arc::new(crate::scripted_provider::ScriptedProvider::with_scripts(
        vec![vec![
            Ok(ChatEvent::Delta("Fix login".into())),
            crate::scripted_provider::usage(20, 3),
            crate::scripted_provider::done("stop"),
        ]],
    ));
    let (counting, title) = title_through(provider).await;
    assert_eq!(title.expect("title").as_deref(), Some("Fix login"));
    let opened = provisional_of(&counting, "open");
    assert_eq!(opened.len(), 1);
    let usage = counting.usage.lock().unwrap().clone();
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].idempotency_key(), Some(opened[0].as_str()));
    assert_eq!(provisional_of(&counting, "settled"), opened);
}

#[tokio::test]
async fn a_title_provider_that_refused_releases_the_reservation_at_zero() {
    let provider = Arc::new(crate::scripted_provider::ScriptedProvider::failing_open(
        vec![ProviderError::Unauthorized],
    ));
    let (counting, title) = title_through(provider).await;
    assert!(title.is_err());
    assert!(counting.usage.lock().unwrap().is_empty());
    let settled = counting.budget_settlements.lock().unwrap().clone();
    assert_eq!(settled.len(), 1);
    assert_eq!(
        (settled[0].input_tokens, settled[0].output_tokens),
        (Some(0), Some(0))
    );
    assert_eq!(
        provisional_of(&counting, "discard"),
        provisional_of(&counting, "open")
    );
}

#[tokio::test]
async fn a_title_provider_that_may_have_billed_is_charged_the_prompt_estimate() {
    let provider = Arc::new(crate::scripted_provider::ScriptedProvider::failing_open(
        vec![ProviderError::Timeout],
    ));
    let (counting, title) = title_through(provider).await;
    assert!(title.is_err());
    let usage = counting.usage.lock().unwrap().clone();
    assert_eq!(usage.len(), 1);
    assert_eq!(
        usage[0].measurement_source,
        crate::admin::UsageMeasurement::Estimated
    );
    assert_eq!(usage[0].output_tokens, 0);
    assert_eq!(
        usage[0].idempotency_key(),
        provisional_of(&counting, "open")
            .first()
            .map(String::as_str)
    );
}

#[tokio::test(start_paused = true)]
async fn a_title_provider_that_never_answers_is_cut_off_at_the_auxiliary_cap_and_charged() {
    let provider = Arc::new(crate::scripted_provider::ScriptedProvider::hanging_open());
    let started = tokio::time::Instant::now();
    let (counting, title) = title_through(provider).await;
    assert!(
        started.elapsed()
            <= gateway_core::provisional_usage::AUXILIARY_CALL_TIMEOUT
                + std::time::Duration::from_secs(1)
    );
    assert!(title.is_err());
    let usage = counting.usage.lock().unwrap().clone();
    assert_eq!(usage.len(), 1);
    assert_eq!(
        usage[0].measurement_source,
        crate::admin::UsageMeasurement::Estimated
    );
    assert_eq!(
        usage[0].idempotency_key(),
        provisional_of(&counting, "open")
            .first()
            .map(String::as_str)
    );
}
