use super::*;

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_over_quota_user_cannot_compact_manually_or_automatically() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = over_quota_admin();
    admin.serve_allowed_models(Some(vec![conversation.clone()]));
    let policy = ContextPolicyManaged::default();

    let manual = compact_session(CompactSessionInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        compaction_model: None,
        content_scanner: None,
        auto: false,
        threshold: compaction_threshold(&policy),
        request_log_surface: RequestLogSurface::SessionSummarize,
    })
    .await;
    assert!(matches!(
        manual,
        Err(GatewayError::Forbidden(
            crate::error::ForbiddenReason::Quota(_)
        ))
    ));

    let auto = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    assert_ne!(
        auto,
        AutoCompactOutcome::Compacted {
            summary_body: SUMMARY.to_string(),
            kept: MIN_MESSAGES_TO_KEEP,
        }
    );
    assert!(
        provider.models().is_empty(),
        "no summary model call while over quota"
    );
    assert!(admin.usage.lock().expect("usage").is_empty());
}

fn registry(provider: Arc<ScriptedProvider>) -> ProviderRegistry {
    let mut providers = ProviderRegistry::new();
    providers.insert("fake", provider);
    providers
}

fn client_history() -> Vec<ChatMessage> {
    vec![
        text(MessageRole::System, "instructions"),
        text(MessageRole::User, "u1"),
        text(MessageRole::Assistant, "a1"),
        text(MessageRole::User, "u2"),
        text(MessageRole::Assistant, "a2"),
        text(MessageRole::User, "u3"),
        text(MessageRole::Assistant, "a3"),
        text(MessageRole::User, "u4"),
    ]
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn the_trigger_turn_compacts_the_stored_path_and_returns_the_splice_inputs() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    admin.serve_allowed_models(Some(vec![conversation.clone(), fake("mini")]));
    let policy = ContextPolicyManaged {
        compaction_model: Some(fake_ref("mini")),
        ..ContextPolicyManaged::default()
    };
    let input = || AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    };

    let outcome = maybe_auto_compact(input()).await;

    assert_eq!(
        outcome,
        AutoCompactOutcome::Compacted {
            summary_body: SUMMARY.to_string(),
            kept: MIN_MESSAGES_TO_KEEP,
        }
    );
    assert_eq!(provider.models(), ["mini".to_string()]);

    let usage = admin.usage.lock().expect("usage").clone();
    assert_eq!(usage.len(), 1, "the summary call is metered");
    assert_eq!(usage[0].model_id, "mini");
    assert_eq!(usage[0].input_tokens, 900);
    assert_eq!(usage[0].output_tokens, 40);
    assert_eq!(usage[0].session_id, Some(session_id.to_string()));
    let logs = admin.request_logs.lock().expect("logs").clone();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].model, "mini");
    assert_eq!(logs[0].outcome, "ok");
    assert_eq!(logs[0].source_surface, "gateway_native_chat");

    let stored = stored_path(&db, &kek, &authed, session_id).await;
    assert_eq!(
        stored,
        vec![
            (MessageRole::User, COMPACTION_USER_TEXT.to_string()),
            (MessageRole::Assistant, SUMMARY.to_string()),
            (MessageRole::Assistant, "a2".to_string()),
            (MessageRole::User, "u3".to_string()),
            (MessageRole::Assistant, "a3".to_string()),
            (MessageRole::User, "u4".to_string()),
        ]
    );

    let AutoCompactOutcome::Compacted { summary_body, kept } = outcome else {
        panic!("compacted");
    };
    let upstream = splice_compacted_history(client_history(), &summary_body, kept);
    let upstream_non_system: Vec<(MessageRole, String)> = contents(&upstream)
        .into_iter()
        .filter(|(role, _)| *role != MessageRole::System)
        .collect();
    assert_eq!(
        upstream_non_system, stored,
        "the triggering turn sends upstream exactly what the next turn will load"
    );

    assert_eq!(
        maybe_auto_compact(input()).await,
        AutoCompactOutcome::NotRun
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_turn_that_is_not_due_never_asks_for_the_allowlist() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_session(&db, &kek, &authed, &conversation, "u1", 30_000).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    admin.serve_allowed_models(Some(vec![conversation.clone(), fake("mini")]));
    let policy = ContextPolicyManaged {
        compaction_model: Some(fake_ref("mini")),
        ..ContextPolicyManaged::default()
    };
    let outcome = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    assert_eq!(outcome, AutoCompactOutcome::NotRun);
    assert_eq!(admin.allowed_calls.load(Ordering::SeqCst), 0);
    assert!(provider.models().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_failing_compaction_model_retries_once_with_the_conversation_model() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::failing_for(&["mini"]);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    admin.serve_allowed_models(Some(vec![conversation.clone(), fake("mini")]));
    let policy = ContextPolicyManaged {
        compaction_model: Some(fake_ref("mini")),
        ..ContextPolicyManaged::default()
    };
    let outcome = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    assert!(matches!(outcome, AutoCompactOutcome::Compacted { .. }));
    assert_eq!(provider.models(), ["mini".to_string(), "big".to_string()]);
    let logs = admin.request_logs.lock().expect("logs").clone();
    let outcomes: Vec<(&str, &str)> = logs
        .iter()
        .map(|log| (log.model.as_str(), log.outcome.as_str()))
        .collect();
    assert_eq!(outcomes, [("mini", "provider_error"), ("big", "ok")]);
    let usage = admin.usage.lock().expect("usage").clone();
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].model_id, "big");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_failed_summary_is_not_retried_on_the_next_turn() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::failing_for(&["big"]);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();
    let input = || AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    };
    assert_eq!(
        maybe_auto_compact(input()).await,
        AutoCompactOutcome::Failed
    );
    assert_eq!(
        maybe_auto_compact(input()).await,
        AutoCompactOutcome::NotRun
    );
    assert_eq!(
        provider.models(),
        ["big".to_string()],
        "the cooldown holds after a failure"
    );
    assert_eq!(stored_path(&db, &kek, &authed, session_id).await.len(), 7);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn two_simultaneous_compactions_of_one_session_commit_once() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();
    let manual = || {
        run_session_compaction(CompactSessionInput {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: &admin,
            providers: &providers,
            session_id,
            model: &conversation,
            compaction_model: None,
            content_scanner: None,
            auto: false,
            threshold: compaction_threshold(&policy),
            request_log_surface: RequestLogSurface::SessionSummarize,
        })
    };
    let (first, second) = tokio::join!(manual(), manual());
    let compacted = [first.expect("first"), second.expect("second")]
        .iter()
        .filter(|run| matches!(run, CompactionRun::Compacted { .. }))
        .count();
    assert_eq!(compacted, 1, "the row lock and path re-check admit one");
    let stored = stored_path(&db, &kek, &authed, session_id).await;
    assert_eq!(stored.len(), 6);
    assert_eq!(stored[1], (MessageRole::Assistant, SUMMARY.to_string()));
    assert_eq!(provider.models(), ["big".to_string()]);
    assert_eq!(admin.usage.lock().expect("usage").len(), 1);

    let auto = || AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id: Uuid::new_v4(),
        model: &conversation,
        policy: &policy,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    };
    let racing = seed_long_session(&db, &kek, &authed, &conversation).await;
    let (a, b) = tokio::join!(
        maybe_auto_compact(AutoCompactInput {
            session_id: racing,
            ..auto()
        }),
        maybe_auto_compact(AutoCompactInput {
            session_id: racing,
            ..auto()
        })
    );
    let wins = [a, b]
        .iter()
        .filter(|outcome| matches!(outcome, AutoCompactOutcome::Compacted { .. }))
        .count();
    assert_eq!(wins, 1);
    assert_eq!(provider.models().len(), 2);
    assert_eq!(admin.usage.lock().expect("usage").len(), 2);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn another_users_request_neither_takes_nor_reports_the_owners_compaction_claim() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let owner = test_auth();
    let stranger = AuthContext::for_test(owner.tenant(), crate::ids::UserId::new(Uuid::new_v4()));
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &owner, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();
    let as_owner = CompactSessionInput {
        db: &db,
        kek: &kek,
        authed: &owner,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        compaction_model: None,
        content_scanner: None,
        auto: false,
        threshold: compaction_threshold(&policy),
        request_log_surface: RequestLogSurface::SessionSummarize,
    };
    let as_stranger = CompactSessionInput {
        authed: &stranger,
        ..as_owner
    };

    let held = CompactionInFlight::claim(session_id).expect("owner claim");
    assert!(
        matches!(
            run_session_compaction(as_stranger).await,
            Err(GatewayError::NotFound)
        ),
        "ownership must be answered before the in-flight claim is consulted"
    );
    drop(held);

    assert!(matches!(
        run_session_compaction(CompactSessionInput {
            authed: &stranger,
            ..as_owner
        })
        .await,
        Err(GatewayError::NotFound)
    ));
    assert!(
        CompactionInFlight::claim(session_id).is_some(),
        "a refused stranger must not leave the owner's claim held"
    );
    assert!(matches!(
        run_session_compaction(as_owner).await,
        Ok(CompactionRun::Compacted { .. })
    ));
    assert_eq!(provider.models(), ["big".to_string()]);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn compacting_a_just_compacted_session_again_is_a_no_op_that_costs_no_model_call() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();
    let manual = || {
        run_session_compaction(CompactSessionInput {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: &admin,
            providers: &providers,
            session_id,
            model: &conversation,
            compaction_model: None,
            content_scanner: None,
            auto: false,
            threshold: compaction_threshold(&policy),
            request_log_surface: RequestLogSurface::SessionSummarize,
        })
    };
    assert!(matches!(
        manual().await.expect("first"),
        CompactionRun::Compacted { .. }
    ));
    let after_first = stored_path(&db, &kek, &authed, session_id).await;
    assert_eq!(manual().await.expect("second"), CompactionRun::NotRun);
    assert_eq!(
        stored_path(&db, &kek, &authed, session_id).await,
        after_first
    );
    assert_eq!(provider.models(), ["big".to_string()]);
    assert_eq!(admin.usage.lock().expect("usage").len(), 1);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_new_dlp_term_in_stored_history_never_reaches_the_summary_model() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_session(
        &db,
        &kek,
        &authed,
        &conversation,
        "the codename is PROJECT-NIGHTJAR",
        110_000,
    )
    .await;
    let provider = ScriptedProvider::replying(
        "## Compaction Summary\n\n### Session goal\n- ship PROJECT-NIGHTJAR",
    );
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();
    let scanner = NeedleScanner;
    let outcome = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &policy,
        content_scanner: Some(&scanner),
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    let sent = provider.every_message_sent();
    assert!(
        sent.iter().all(|message| !message.contains(SECRET)),
        "{sent:?}"
    );
    assert!(sent.iter().any(|message| message.contains(MASK)));
    let AutoCompactOutcome::Compacted { summary_body, .. } = outcome else {
        panic!("compacted: {outcome:?}");
    };
    assert!(!summary_body.contains(SECRET));
    assert!(summary_body.contains(MASK));
    let stored = stored_path(&db, &kek, &authed, session_id).await;
    assert!(stored.iter().all(|(_, content)| !content.contains(SECRET)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_engine_request_is_never_spliced_but_a_webui_request_is() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let policy = ContextPolicyManaged::default();

    let engine_session = seed_long_session(&db, &kek, &authed, &conversation).await;
    let (engine_history, engine_compacted) = compact_for_turn(
        AutoCompactInput {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: &admin,
            providers: &providers,
            session_id: engine_session,
            model: &conversation,
            policy: &policy,
            content_scanner: None,
            request_log_surface: RequestLogSurface::NativeChat,
        },
        true,
        client_history(),
    )
    .await;
    assert!(!engine_compacted);
    assert_eq!(contents(&engine_history), contents(&client_history()));
    assert!(provider.models().is_empty());
    assert_eq!(
        stored_path(&db, &kek, &authed, engine_session).await.len(),
        7
    );

    let webui_session = seed_long_session(&db, &kek, &authed, &conversation).await;
    let (webui_history, webui_compacted) = compact_for_turn(
        AutoCompactInput {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: &admin,
            providers: &providers,
            session_id: webui_session,
            model: &conversation,
            policy: &policy,
            content_scanner: None,
            request_log_surface: RequestLogSurface::NativeChat,
        },
        false,
        client_history(),
    )
    .await;
    assert!(webui_compacted);
    assert_eq!(webui_history.len(), 7);
    assert_eq!(webui_history[2].content, SUMMARY);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn auto_off_leaves_the_stored_path_alone_but_manual_summarise_still_runs() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = kek();
    let authed = test_auth();
    let conversation = fake("big");
    let session_id = seed_long_session(&db, &kek, &authed, &conversation).await;
    let provider = ScriptedProvider::replying(SUMMARY);
    let providers = registry(provider.clone());
    let admin = admin_with_credential();
    let off = ContextPolicyManaged {
        auto_compaction: false,
        ..ContextPolicyManaged::default()
    };

    let outcome = maybe_auto_compact(AutoCompactInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        policy: &off,
        content_scanner: None,
        request_log_surface: RequestLogSurface::NativeChat,
    })
    .await;
    assert_eq!(outcome, AutoCompactOutcome::NotRun);
    assert!(provider.models().is_empty());

    let manual = compact_session(CompactSessionInput {
        db: &db,
        kek: &kek,
        authed: &authed,
        admin: &admin,
        providers: &providers,
        session_id,
        model: &conversation,
        compaction_model: None,
        content_scanner: None,
        auto: false,
        threshold: compaction_threshold(&off),
        request_log_surface: RequestLogSurface::SessionSummarize,
    })
    .await
    .expect("manual summarise");
    assert!(manual.compacted);
    let logs = admin.request_logs.lock().expect("logs").clone();
    assert_eq!(
        logs.len(),
        1,
        "the manual summary call is request-logged once"
    );
    assert_eq!(logs[0].source_surface, "gateway_session_summarize");
    assert_eq!(logs[0].outcome, "ok");

    let retained = stored_path(&db, &kek, &authed, session_id).await;
    assert_eq!(
        manual.prompt_tokens_after,
        Some(summary::estimate_text_tokens(
            retained.iter().map(|(_, content)| content.as_str())
        ))
    );
    let next = crate::routes::compat::parse_native_turn(
        session_id,
        serde_json::json!({
            "model":"big", "messages":[{"role":"user","content":"next fixture turn"}]
        }),
    )
    .expect("next request");
    let next_context = crate::routes::chat::turn_history::turn_messages(
        &db,
        &kek,
        &authed,
        crate::routes::chat::turn_history::HistoryOwner::Server,
        &next,
    )
    .await
    .expect("server-held history");
    let expected: Vec<&str> = retained
        .iter()
        .map(|(_, content)| content.as_str())
        .chain(["next fixture turn"])
        .collect();
    assert_eq!(
        next_context
            .messages
            .iter()
            .map(|m| m.content.as_str())
            .collect::<Vec<_>>(),
        expected
    );
    assert!(expected.contains(&SUMMARY));
    let tail: Vec<String> = retained
        .into_iter()
        .skip(2)
        .map(|(_, content)| content)
        .collect();
    assert_eq!(
        tail,
        ["a2", "u3", "a3", "u4"],
        "the kept messages are re-parented before the compacted ones are deleted, \
         so the cascading parent edge cannot take the kept tail with them"
    );
}
