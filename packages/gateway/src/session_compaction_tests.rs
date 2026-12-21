use serde::Deserialize;

use super::*;

const FIXTURES: &str = include_str!("../../platform-core/src/schemas/context-policy-fixtures.json");

#[derive(Deserialize)]
struct Fixtures {
    messages: FixtureMessages,
    cases: Vec<FixtureCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureMessages {
    overflow: String,
    compacted: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureCase {
    name: String,
    runtime: String,
    context: i64,
    output: i64,
    prompt_tokens: u32,
    threshold_percent: Option<u8>,
    usable: i64,
    expected: bool,
}

fn fixtures() -> Fixtures {
    serde_json::from_str(FIXTURES).expect("context policy fixtures parse")
}

fn gateway_threshold(percent: Option<u8>) -> f64 {
    compaction_threshold(&ContextPolicyManaged {
        compaction_threshold_percent: percent,
        ..ContextPolicyManaged::default()
    })
}

fn clamp_u32(value: i64) -> u32 {
    u32::try_from(value.max(0)).expect("fixture value fits u32")
}

#[test]
fn every_gateway_fixture_case_matches_should_compact() {
    let cases: Vec<FixtureCase> = fixtures()
        .cases
        .into_iter()
        .filter(|case| case.runtime == "gateway")
        .collect();
    assert!(cases.len() >= 6, "the fixture must carry gateway cases");
    for case in cases {
        let context = clamp_u32(case.context);
        let output = clamp_u32(case.output);
        assert_eq!(
            i64::from(usable_context_tokens(context, output)),
            case.usable.max(0),
            "{}: usable window",
            case.name
        );
        assert_eq!(
            should_compact(
                case.prompt_tokens,
                context,
                output,
                gateway_threshold(case.threshold_percent),
            ),
            case.expected,
            "{}",
            case.name
        );
    }
}

#[test]
fn the_user_facing_messages_match_the_shared_fixture() {
    let messages = fixtures().messages;
    assert_eq!(COMPACTED_NOTICE, messages.compacted);
    assert_eq!(crate::error::CONTEXT_OVERFLOW_MESSAGE, messages.overflow);
}

#[test]
fn no_policy_means_the_built_in_85_percent_threshold() {
    assert_eq!(
        compaction_threshold(&ContextPolicyManaged::default()),
        DEFAULT_COMPACTION_THRESHOLD
    );
    assert_eq!(DEFAULT_COMPACTION_THRESHOLD, 0.85);
    assert_eq!(MIN_MESSAGES_TO_KEEP, 4);
    assert_eq!(gateway_threshold(Some(70)), 0.7);
}

#[test]
fn should_compact_respects_threshold() {
    let context = 128_000u32;
    let output = 8_192u32;
    let usable = usable_context_tokens(context, output);
    let threshold = (f64::from(usable) * DEFAULT_COMPACTION_THRESHOLD) as u32;
    assert!(!should_compact(
        threshold,
        context,
        output,
        DEFAULT_COMPACTION_THRESHOLD
    ));
    assert!(should_compact(
        threshold + 1,
        context,
        output,
        DEFAULT_COMPACTION_THRESHOLD
    ));
    assert!(!should_compact(u32::MAX, 0, output, 0.5));
}

fn path_message(role: MessageRole, content: &str, tokens_prompt: i32) -> PathMessage {
    PathMessage {
        id: Uuid::new_v4(),
        parent_id: None,
        role,
        content: content.into(),
        tokens_prompt,
    }
}

#[test]
fn skips_compaction_summary_for_token_count() {
    let path = vec![
        path_message(
            MessageRole::Assistant,
            "## Compaction Summary\n\n### Session goal\n- x",
            90_000,
        ),
        path_message(MessageRole::Assistant, "Answer", 12_000),
    ];
    assert_eq!(last_assistant_prompt_tokens(&path), 12_000);
}

#[test]
fn a_long_engine_turn_on_one_gateway_session_reaches_the_auto_compaction_trigger() {
    let instruction = "refactor the parser";
    let mut path = Vec::new();
    for step in 1..=3 {
        path.push(path_message(MessageRole::User, instruction, 0));
        path.push(path_message(
            MessageRole::Assistant,
            "calling tools",
            35_000 * step,
        ));
    }
    path.push(path_message(MessageRole::User, instruction, 0));
    assert_eq!(path.len(), 7);
    assert!(
        auto_compaction_due(&path, 128_000, 16_384, DEFAULT_COMPACTION_THRESHOLD),
        "every engine step re-persists the turn's user message on the same gateway session, \
         so a long tool loop grows the stored path past the keep window and the gateway would \
         compact it unless the engine claims client side compaction"
    );
    let short_turn = &path[..3];
    assert!(!auto_compaction_due(
        short_turn,
        128_000,
        16_384,
        DEFAULT_COMPACTION_THRESHOLD
    ));
}

fn test_auth() -> AuthContext {
    AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    )
}

fn text(role: MessageRole, content: &str) -> ChatMessage {
    ChatMessage::text(role, content.to_string())
}

fn contents(messages: &[ChatMessage]) -> Vec<(MessageRole, String)> {
    messages
        .iter()
        .map(|message| (message.role, message.content.clone()))
        .collect()
}

#[test]
fn the_splice_keeps_the_system_prefix_then_the_summary_then_the_kept_tail() {
    let upstream = vec![
        text(MessageRole::System, "language"),
        text(MessageRole::System, "instructions"),
        text(MessageRole::User, "u1"),
        text(MessageRole::Assistant, "a1"),
        text(MessageRole::User, "u2"),
        text(MessageRole::Assistant, "a2"),
        text(MessageRole::User, "u3"),
        text(MessageRole::Assistant, "a3"),
        text(MessageRole::User, "u4"),
    ];
    let spliced = splice_compacted_history(upstream, "## Compaction Summary\n\nbody", 4);
    assert_eq!(
        contents(&spliced),
        vec![
            (MessageRole::System, "language".to_string()),
            (MessageRole::System, "instructions".to_string()),
            (MessageRole::User, COMPACTION_USER_TEXT.to_string()),
            (
                MessageRole::Assistant,
                "## Compaction Summary\n\nbody".to_string()
            ),
            (MessageRole::Assistant, "a2".to_string()),
            (MessageRole::User, "u3".to_string()),
            (MessageRole::Assistant, "a3".to_string()),
            (MessageRole::User, "u4".to_string()),
        ]
    );
}

#[test]
fn the_splice_drops_client_system_messages_outside_the_prefix() {
    let upstream = vec![
        text(MessageRole::System, "persona"),
        text(MessageRole::User, "u1"),
        text(MessageRole::System, "stray"),
        text(MessageRole::Assistant, "a1"),
        text(MessageRole::User, "u2"),
    ];
    let spliced = splice_compacted_history(upstream, "summary", 2);
    assert_eq!(
        contents(&spliced),
        vec![
            (MessageRole::System, "persona".to_string()),
            (MessageRole::User, COMPACTION_USER_TEXT.to_string()),
            (MessageRole::Assistant, "summary".to_string()),
            (MessageRole::Assistant, "a1".to_string()),
            (MessageRole::User, "u2".to_string()),
        ]
    );
}

#[test]
fn the_splice_never_orphans_a_tool_result_from_its_call() {
    let upstream = vec![
        text(MessageRole::User, "u1"),
        ChatMessage {
            reasoning: None,
            role: MessageRole::Assistant,
            content: String::new(),
            tool_calls: Some(Vec::new()),
            tool_call_id: None,
            attachments: Vec::new(),
        },
        ChatMessage {
            reasoning: None,
            role: MessageRole::Tool,
            content: "result".into(),
            tool_calls: None,
            tool_call_id: Some("call-1".into()),
            attachments: Vec::new(),
        },
        text(MessageRole::Assistant, "a1"),
        text(MessageRole::User, "u2"),
    ];
    let spliced = splice_compacted_history(upstream, "summary", 3);
    let roles: Vec<MessageRole> = spliced.iter().map(|message| message.role).collect();
    assert_eq!(
        roles,
        vec![
            MessageRole::User,
            MessageRole::Assistant,
            MessageRole::Assistant,
            MessageRole::Tool,
            MessageRole::Assistant,
            MessageRole::User,
        ]
    );
}

#[test]
fn the_splice_keeps_everything_when_the_client_sent_fewer_than_kept() {
    let upstream = vec![
        text(MessageRole::System, "s"),
        text(MessageRole::User, "only"),
    ];
    let spliced = splice_compacted_history(upstream, "summary", 4);
    assert_eq!(spliced.len(), 4);
    assert_eq!(spliced[3].content, "only");
}

#[tokio::test]
async fn auto_compaction_does_nothing_when_the_policy_turns_it_off() {
    use crate::web::test_admin::CountingAdmin;
    let admin = CountingAdmin::serving(None);
    let policy = ContextPolicyManaged {
        auto_compaction: false,
        ..ContextPolicyManaged::default()
    };
    let db = crate::db::Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .expect("lazy pool");
    let kek = Arc::new(
        RootKek::from_secret(&secrecy::SecretString::from("x".repeat(32))).expect("root kek"),
    );
    let authed = test_auth();
    let providers = ProviderRegistry::new();
    let model = ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    };
    let outcome = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id: Uuid::new_v4(),
        model: &model,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    assert_eq!(outcome, AutoCompactOutcome::NotRun);
    assert_eq!(
        admin
            .allowed_calls
            .load(std::sync::atomic::Ordering::SeqCst),
        0
    );
}

fn conversation_model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-big".into(),
    }
}

fn mini_model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-mini".into(),
    }
}

fn mini_ref() -> CompactionModelRef {
    CompactionModelRef {
        provider_id: "openai".into(),
        model_id: "gpt-mini".into(),
    }
}

fn catalogue_with_mini_context(context: u64) -> Vec<crate::admin::ConsoleChatProvider> {
    serde_json::from_value(serde_json::json!([{
        "id": "openai",
        "name": "OpenAI",
        "models": {
            "gpt-mini": { "id": "gpt-mini", "name": "GPT mini", "limit": { "context": context, "output": 4096 } },
            "gpt-big": { "id": "gpt-big", "name": "GPT big", "limit": { "context": 400000, "output": 32000 } }
        },
        "defaultModelId": "gpt-mini",
        "authType": "api_key"
    }]))
    .unwrap()
}

async fn candidates(
    admin: &crate::web::test_admin::CountingAdmin,
    configured: Option<&CompactionModelRef>,
    catalogue: Option<&[crate::admin::ConsoleChatProvider]>,
    content_tokens: u32,
) -> Vec<ModelInfo> {
    let authed = test_auth();
    let providers = ProviderRegistry::new();
    let conversation = conversation_model();
    summary::summary_candidates(&summary::SummaryRequest {
        admin,
        providers: &providers,
        authed: &authed,
        session_id: Uuid::new_v4(),
        conversation_model: &conversation,
        compaction_model: configured,
        catalogue,
        conversation: &[],
        content_tokens,
        request_log_surface: RequestLogSurface::SessionSummarize,
    })
    .await
}

#[tokio::test]
async fn the_summary_model_falls_back_to_the_conversation_model() {
    use crate::web::test_admin::CountingAdmin;
    let admin = CountingAdmin::serving(None);
    assert_eq!(
        candidates(&admin, None, None, 1_000).await,
        vec![conversation_model()]
    );
    assert_eq!(
        admin
            .allowed_calls
            .load(std::sync::atomic::Ordering::SeqCst),
        0,
        "no configured model means no allowlist lookup"
    );
    assert_eq!(
        candidates(&admin, Some(&mini_ref()), None, 1_000).await,
        vec![conversation_model()],
        "an allowlist the console cannot serve never routes the summary elsewhere"
    );
}

#[tokio::test]
async fn an_allowed_compaction_model_is_tried_first_then_the_conversation_model() {
    use crate::web::test_admin::CountingAdmin;
    let admin = CountingAdmin::serving(None);
    admin.serve_allowed_models(Some(vec![conversation_model(), mini_model()]));
    let catalogue = catalogue_with_mini_context(128_000);
    assert_eq!(
        candidates(&admin, Some(&mini_ref()), Some(&catalogue), 20_000).await,
        vec![mini_model(), conversation_model()]
    );
    let other_provider = CompactionModelRef {
        provider_id: "anthropic".into(),
        model_id: "gpt-mini".into(),
    };
    assert_eq!(
        candidates(&admin, Some(&other_provider), Some(&catalogue), 20_000).await,
        vec![conversation_model()],
        "a model the user may not use falls back to the conversation model"
    );
}

#[tokio::test]
async fn a_compaction_model_with_too_small_a_window_is_skipped() {
    use crate::web::test_admin::CountingAdmin;
    let admin = CountingAdmin::serving(None);
    admin.serve_allowed_models(Some(vec![conversation_model(), mini_model()]));
    let small = catalogue_with_mini_context(16_000);
    assert_eq!(
        candidates(&admin, Some(&mini_ref()), Some(&small), 100_000).await,
        vec![conversation_model()]
    );
    assert_eq!(
        candidates(&admin, Some(&mini_ref()), Some(&small), 14_000).await,
        vec![conversation_model()],
        "the summary's own output needs headroom inside the window"
    );
    assert_eq!(
        candidates(&admin, Some(&mini_ref()), Some(&small), 8_000).await,
        vec![mini_model(), conversation_model()]
    );
}

#[test]
fn the_window_check_leaves_room_for_the_prompt_and_the_summary() {
    assert!(summary::summary_fits(128_000, 100_000));
    assert!(!summary::summary_fits(
        128_000,
        128_000 - summary::SUMMARY_MAX_TOKENS
    ));
    assert!(!summary::summary_fits(0, 0));
    let conversation = vec![text(MessageRole::User, &"x".repeat(4_001))];
    assert_eq!(summary::estimate_tokens(&conversation), 1_001);
}

#[test]
fn model_limits_read_the_catalogue_or_fall_back_to_defaults() {
    let catalogue = catalogue_with_mini_context(16_000);
    assert_eq!(
        model_limits(Some(&catalogue), &mini_model()),
        (16_000, 4096)
    );
    assert_eq!(
        model_limits(None, &mini_model()),
        (DEFAULT_CONTEXT_LIMIT, DEFAULT_OUTPUT_LIMIT)
    );
}

#[test]
fn an_unknown_model_gets_the_context_default_the_engine_also_assumes() {
    let fixture: serde_json::Value =
        serde_json::from_str(FIXTURES).expect("context policy fixtures parse");
    assert_eq!(DEFAULT_CONTEXT_LIMIT, 128_000);
    assert_eq!(
        fixture["unknownModelContextTokens"],
        serde_json::json!(DEFAULT_CONTEXT_LIMIT)
    );
    assert_eq!(
        model_limits(None, &mini_model()).0,
        ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS
    );
}

#[test]
fn only_one_concurrent_turn_can_claim_an_auto_compaction() {
    let session = Uuid::new_v4();
    let claims: Vec<bool> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| claim_auto_compaction(session)))
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().expect("join"))
            .collect()
    });
    assert_eq!(claims.iter().filter(|claimed| **claimed).count(), 1);
    assert!(!can_auto_compact_session(session));
    assert!(can_auto_compact_session(Uuid::new_v4()));
}

#[test]
fn a_prefix_holding_only_the_previous_compaction_has_nothing_new_to_fold() {
    let marker = path_message(MessageRole::User, COMPACTION_USER_TEXT, 0);
    let summary = path_message(
        MessageRole::Assistant,
        "## Compaction Summary\n\n### Session goal\n- x",
        900,
    );
    let fresh = path_message(MessageRole::User, "u5", 0);
    assert!(holds_only_prior_compaction(&[
        marker.clone(),
        summary.clone()
    ]));
    assert!(holds_only_prior_compaction(std::slice::from_ref(&summary)));
    assert!(!holds_only_prior_compaction(&[
        marker.clone(),
        summary.clone(),
        fresh.clone()
    ]));
    assert!(!holds_only_prior_compaction(std::slice::from_ref(&fresh)));
    assert!(!holds_only_prior_compaction(&[path_message(
        MessageRole::User,
        "## Compaction Summary pasted by the user",
        0,
    )]));
    assert!(!holds_only_prior_compaction(&[path_message(
        MessageRole::Assistant,
        COMPACTION_USER_TEXT,
        0,
    )]));
    assert!(!holds_only_prior_compaction(&[]));
}

#[test]
fn a_second_compaction_of_a_session_in_flight_is_refused_until_the_first_ends() {
    let session = Uuid::new_v4();
    let first = CompactionInFlight::claim(session).expect("first claim");
    assert!(CompactionInFlight::claim(session).is_none());
    let other = CompactionInFlight::claim(Uuid::new_v4());
    assert!(other.is_some());
    drop(first);
    assert!(CompactionInFlight::claim(session).is_some());
}

#[test]
fn only_one_thread_can_hold_a_session_compaction() {
    let session = Uuid::new_v4();
    let barrier = std::sync::Barrier::new(8);
    let held: Vec<bool> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    let claim = CompactionInFlight::claim(session);
                    barrier.wait();
                    claim.is_some()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().expect("join"))
            .collect()
    });
    assert_eq!(held.iter().filter(|held| **held).count(), 1);
    assert!(CompactionInFlight::claim(session).is_some());
}

#[path = "session_compaction_db_tests.rs"]
mod db_backed;

#[test]
fn the_quota_check_runs_before_the_summary_model_is_called() {
    let source = include_str!("session_compaction.rs");
    let start = source
        .find("pub async fn run_session_compaction(")
        .expect("fn");
    let body = &source[start..];
    let gate = body
        .find("quota_gate::enforce_quota(")
        .expect("quota gate present");
    let call = body.find("summary::summarise(").expect("summary call");
    assert!(gate < call);
}

#[tokio::test]
async fn the_summary_request_never_carries_attachment_bytes() {
    use crate::scripted_provider::{ScriptedProvider, done};
    use crate::web::test_admin::CountingAdmin;
    let admin = CountingAdmin::serving(None);
    admin.serve_credential(Some("sk-test"));
    let provider = std::sync::Arc::new(ScriptedProvider::with_scripts(vec![vec![
        Ok(crate::providers::ChatEvent::Delta("summary text".into())),
        done("stop"),
    ]]));
    let mut providers = ProviderRegistry::new();
    providers.insert("openai", provider.clone());
    let authed = test_auth();
    let model = conversation_model();
    let conversation = vec![
        ChatMessage {
            reasoning: None,
            attachments: vec![crate::providers::Attachment {
                filename: "shot.png".into(),
                mime_type: "image/png".into(),
                data: b"carried-image-bytes".to_vec(),
                kind: crate::providers::AttachmentKind::Image,
            }],
            ..text(MessageRole::User, "describe the image")
        },
        text(MessageRole::Assistant, "a blue square"),
    ];
    let outcome = summary::summarise(summary::SummaryRequest {
        admin: &admin,
        providers: &providers,
        authed: &authed,
        session_id: Uuid::new_v4(),
        conversation_model: &model,
        compaction_model: None,
        catalogue: None,
        conversation: &conversation,
        content_tokens: 100,
        request_log_surface: RequestLogSurface::SessionSummarize,
    })
    .await;
    assert!(matches!(outcome, Ok(Some(_))));
    let requests = provider
        .requests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert_eq!(requests.len(), 1);
    assert!(!requests[0].has_attachments());
    assert!(
        requests[0]
            .messages
            .iter()
            .all(|message| !message.content.contains("carried-image-bytes"))
    );
}
