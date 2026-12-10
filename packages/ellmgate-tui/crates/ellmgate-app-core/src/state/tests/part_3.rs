use super::*;

#[test]
fn slash_variant_cycles_reasoning_effort_variants_with_auto_first() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let model = ellmgate_engine_api::catalog::ModelInfo {
        variants: vec![String::from("high"), String::from("low")],
        ..ellmgate_client::testing::model("openai", "gpt")
    };
    let list = vec![ellmgate_client::testing::provider(
        "openai",
        "OpenAI",
        vec![model],
    )];
    app.apply(AppEvent::Providers(list));
    app.selected_model = Some(("openai".into(), "gpt".into()));
    assert!(app.selected_variant.is_none());
    app.dispatch_command("variant");
    assert_eq!(app.selected_variant.as_deref(), Some("auto"));
    assert!(app.send_variant().is_none());
    app.dispatch_command("variant");
    assert_eq!(app.selected_variant.as_deref(), Some("high"));
    assert_eq!(app.send_variant().as_deref(), Some("high"));
    app.dispatch_command("variant");
    assert_eq!(app.selected_variant.as_deref(), Some("low"));
    app.dispatch_command("variant");
    assert_eq!(app.selected_variant.as_deref(), Some("auto"));
}

#[test]
fn slash_variant_with_no_variants_reports_none_available() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let list = ellmgate_client::testing::catalog_named(&[(
        "anthropic",
        "Anthropic",
        &["claude-x"] as &[&str],
    )]);
    app.apply(AppEvent::Providers(list));
    app.selected_model = Some(("anthropic".into(), "claude-x".into()));
    app.dispatch_command("variant");
    assert!(app.selected_variant.is_none());
}

#[test]
fn question_mark_opens_help_and_esc_closes_it() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a")]));
    app.apply(key(KeyCode::Char('?')));
    assert!(matches!(app.overlay, Some(Overlay::Help)));
    app.apply(key(KeyCode::Esc));
    assert!(app.overlay.is_none());
}

#[test]
fn composer_supports_delete_word_and_line_editing() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "hello world".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(ctrl(KeyCode::Char('w')));
    assert_eq!(app.composer.lines().join("\n"), "hello ");
    app.apply(ctrl(KeyCode::Char('u')));
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn q_in_composer_types_rather_than_quitting() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(key(KeyCode::Char('q')));
    assert!(!app.should_quit);
    assert_eq!(app.composer.lines().join("\n"), "q");
}

#[test]
fn slash_rename_opens_a_prompt_prefilled_with_the_title() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("rename");
    match &app.overlay {
        Some(Overlay::Prompt(state)) => assert_eq!(state.input, "T"),
        _ => panic!("expected a rename prompt"),
    }
}

#[test]
fn rename_prompt_submits_the_edited_title() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("rename");
    for _ in 0..1 {
        app.apply(key(KeyCode::Backspace));
    }
    for ch in "Docs".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RenameSession { session_id, title }) if session_id == "ses_1" && title == "Docs")
    );
    assert!(app.overlay.is_none());
}

#[test]
fn empty_rename_is_rejected_without_an_effect() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("rename");
    app.apply(key(KeyCode::Backspace));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
}

#[test]
fn delete_requires_a_confirm_and_defaults_to_no() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(key(KeyCode::Char('?')));
    app.apply(key(KeyCode::Esc));

    app.dispatch_command("delete");
    assert!(matches!(app.overlay, Some(Overlay::Confirm(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert!(app.overlay.is_none());
}

#[test]
fn confirming_delete_with_y_emits_the_effect() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("delete");
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(effect, Some(Effect::DeleteSession { session_id }) if session_id == "ses_1"));
    assert!(app.overlay.is_none());
}

#[test]
fn submitting_with_no_session_creates_one_then_sends_the_prompt() {
    let mut app = AppState::new();
    app.focus = Focus::Composer;
    for ch in "first message".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::CreateSession)));

    let created = session("ses_new");
    app.apply(AppEvent::SessionCreated(created));
    let effect = app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { session_id, text, .. }) if session_id == "ses_new" && text == "first message")
    );
}

#[test]
fn opening_an_existing_session_drops_a_stale_pending_prompt() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_a")]));
    app.focus = Focus::Composer;
    for ch in "draft".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    app.focus = Focus::Sessions;
    app.apply(key(KeyCode::Enter));
    let effect = app.apply(AppEvent::TranscriptLoaded("ses_a".into(), Vec::new()));
    assert!(effect.is_none());
}

#[test]
fn a_managed_command_typed_before_any_session_is_explicitly_opened_creates_a_new_one_instead_of_targeting_whatever_is_selected_in_the_sidebar()
 {
    let mut app = AppState::new();
    app.focus = Focus::Composer;
    app.server_commands = vec![SlashCommand {
        name: "MEME".to_string(),
        description: None,
        agent: None,
        model: None,
        source: None,
        template: String::new(),
        runs_as_delegation: None,
        hints: Vec::new(),
    }];
    app.apply(AppEvent::Sessions(vec![session("old_a"), session("old_b")]));
    assert!(
        app.transcript.is_none(),
        "no session has been explicitly opened yet"
    );

    let effect = app.slash_dispatch("meme", "", Vec::new());
    assert!(
        matches!(effect, Some(Effect::CreateSession)),
        "must defer to a freshly-created session, not silently target the sidebar's selected (but unopened) session"
    );

    app.apply(AppEvent::SessionCreated(session("ses_new")));
    let effect = app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()));
    match effect {
        Some(Effect::RunCommand {
            session_id,
            command,
            ..
        }) => {
            assert_eq!(session_id, "ses_new");
            assert_eq!(command, "MEME");
        }
        _ => panic!("expected the deferred command to run against the newly-created session"),
    }
}

#[test]
fn typing_a_managed_command_as_the_first_message_of_a_freshly_created_session_runs_it() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    app.server_commands = vec![SlashCommand {
        name: "MEME".to_string(),
        description: None,
        agent: None,
        model: None,
        source: None,
        template: String::new(),
        runs_as_delegation: None,
        hints: Vec::new(),
    }];
    app.apply(key(KeyCode::Up));
    assert!(app.new_session_row);
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::CreateSession)));

    app.apply(AppEvent::SessionCreated(session("ses_new")));
    app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()));
    assert_eq!(app.current_session_id().as_deref(), Some("ses_new"));
    assert_eq!(app.focus, Focus::Composer);

    for ch in "/meme".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    match effect {
        Some(Effect::RunCommand {
            session_id,
            command,
            ..
        }) => {
            assert_eq!(session_id, "ses_new");
            assert_eq!(command, "MEME");
        }
        _ => panic!(
            "expected /meme typed as the first message of a freshly-created session to run immediately"
        ),
    }
}

#[test]
fn running_a_managed_command_with_no_open_session_creates_one_then_runs_it() {
    let mut app = AppState::new();
    app.server_commands = vec![SlashCommand {
        name: "MEME".to_string(),
        description: None,
        agent: None,
        model: None,
        source: None,
        template: String::new(),
        runs_as_delegation: None,
        hints: Vec::new(),
    }];
    let effect = app.slash_dispatch("meme", "cats", Vec::new());
    assert!(matches!(effect, Some(Effect::CreateSession)));

    let created = session("ses_new");
    app.apply(AppEvent::SessionCreated(created));
    let effect = app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()));
    match effect {
        Some(Effect::RunCommand {
            session_id,
            command,
            arguments,
            ..
        }) => {
            assert_eq!(session_id, "ses_new");
            assert_eq!(command, "MEME");
            assert_eq!(arguments, "cats");
        }
        _ => panic!("expected the deferred command to run once the new session's transcript loads"),
    }
}

#[test]
fn opening_an_existing_session_drops_a_stale_pending_command() {
    let mut app = AppState::new();
    app.server_commands = vec![SlashCommand {
        name: "MEME".to_string(),
        description: None,
        agent: None,
        model: None,
        source: None,
        template: String::new(),
        runs_as_delegation: None,
        hints: Vec::new(),
    }];
    let effect = app.slash_dispatch("meme", "", Vec::new());
    assert!(matches!(effect, Some(Effect::CreateSession)));

    app.apply(AppEvent::Sessions(vec![session("ses_a")]));
    app.focus = Focus::Sessions;
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    let effect = app.apply(AppEvent::TranscriptLoaded("ses_a".into(), Vec::new()));
    assert!(effect.is_none());
}

#[test]
fn exit_keyword_and_slash_quit_both_quit() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "exit".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert!(app.should_quit);

    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/exit".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert!(app.should_quit);
}

#[test]
fn esc_from_sessions_focus_requires_a_second_press_before_quitting() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Sessions;

    app.apply(key(KeyCode::Esc));
    assert!(
        !app.should_quit,
        "a single stray esc while backed out of the composer must not close the whole TUI"
    );
    let toast = app
        .toast
        .as_ref()
        .expect("the first esc should warn the user before quitting");
    assert!(toast.text.contains("again to quit"));

    app.apply(key(KeyCode::Esc));
    assert!(
        app.should_quit,
        "a second, deliberate esc press should confirm the quit"
    );
}

#[test]
fn esc_still_reaches_an_active_overlay_even_while_focus_is_sessions() {
    let mut app = AppState::new();
    assert_eq!(
        app.focus,
        Focus::Sessions,
        "default focus before any session is opened"
    );
    app.dispatch_command("theme");
    assert!(matches!(app.overlay, Some(Overlay::Themes { .. })));
    app.apply(key(KeyCode::Esc));
    assert!(
        app.overlay.is_none(),
        "esc must close the active overlay first, not get swallowed by the sessions-focus \
         quit confirmation just because focus happens to still be Sessions underneath it"
    );
    assert!(!app.should_quit);
}

#[test]
fn any_other_key_disarms_a_pending_quit_from_sessions_focus() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Sessions;

    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Esc));
    assert!(
        !app.should_quit,
        "navigating in between the two esc presses should reset the quit confirmation, \
         not carry it across an unrelated keypress"
    );
}

#[test]
fn pressing_i_from_transcript_focus_returns_to_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Transcript;
    app.apply(key(KeyCode::Char('i')));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn pressing_i_from_sessions_focus_returns_to_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Sessions;
    app.apply(key(KeyCode::Char('i')));
    assert_eq!(
        app.focus,
        Focus::Composer,
        "getting back into the prompt should work the same way from either backed-out focus state"
    );
}

#[test]
fn escape_interrupts_the_turn_while_the_session_is_busy() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    assert!(app.is_current_busy());
    app.focus = Focus::Composer;
    let effect = app.apply(key(KeyCode::Esc));
    assert!(matches!(effect, Some(Effect::AbortSession { session_id }) if session_id == "ses_1"));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn session_idle_clears_busy_and_escape_then_does_nothing() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.apply(status_event("ses_1", "idle"));
    assert!(!app.is_current_busy());
    app.focus = Focus::Composer;
    let effect = app.apply(key(KeyCode::Esc));
    assert!(effect.is_none());
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn the_compacted_notice_matches_the_shared_wording() {
    assert_eq!(COMPACTED_NOTICE, context_policy_message("compacted"));
}

#[test]
fn session_compacted_toasts_the_shared_notice_for_the_open_session() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(server(
        r#"{"event":"session.context.compacted","workspace":null,"data":{"sessionId":"ses_1"}}"#,
    ));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(COMPACTED_NOTICE)
    );
}

#[test]
fn session_compacted_for_another_session_does_not_toast() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(server(
        r#"{"event":"session.context.compacted","workspace":null,"data":{"sessionId":"ses_2"}}"#,
    ));
    assert!(app.toast.is_none());
}

#[test]
fn an_overflow_error_from_the_engine_is_shown_verbatim() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let message = format!(
        "{} Run /compact to summarise it now.",
        context_policy_message("overflowAutoOff")
    );
    app.apply(AppEvent::Server(engine_event(
        "session.turn.failed",
        serde_json::json!({
            "sessionId": "ses_1",
            "error": { "code": "context_length_exceeded", "message": message }
        }),
    )));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(message.as_str())
    );
}

#[test]
fn the_engine_compacting_marker_drives_the_indicator_end_to_end() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(!app.is_compacting());
    app.apply(server(r#"{"event":"session.changed","workspace":null,"data":{"session":{"id":"ses_1","workspaceId":"p","workspacePath":"/w","slug":"s","title":"T","engineVersion":"1","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z","compactingSince":"2023-11-14T22:13:20.000Z"}}}"#));
    assert!(app.is_compacting());
    assert_eq!(app.compacting_since_ms(), Some(1_700_000_000_000));
    app.apply(server(r#"{"event":"session.changed","workspace":null,"data":{"session":{"id":"ses_1","workspaceId":"p","workspacePath":"/w","slug":"s","title":"T","engineVersion":"1","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z"}}}"#));
    assert!(!app.is_compacting());
}

fn compaction_settings(disabled: bool) -> ellmgate_engine_api::settings::EffectiveSettings {
    ellmgate_engine_api::settings::EffectiveSettings {
        default_model: None,
        compaction: ellmgate_engine_api::settings::CompactionSettings {
            auto_disabled_by_organisation: disabled,
        },
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ellmgate_engine_api::settings::ExecutionStatus {
            elevated: false,
            kinds: Vec::new(),
            effective: ellmgate_engine_api::settings::ElevatedExecutionMode::Refuse,
        },
    }
}

#[test]
fn the_auto_compaction_label_follows_the_engine_organisation_flag() {
    let mut app = AppState::new();
    assert!(!app.auto_compaction_off_by_organisation);
    app.apply(AppEvent::EngineConfig(compaction_settings(true)));
    assert!(app.auto_compaction_off_by_organisation);
    app.apply(AppEvent::EngineConfig(compaction_settings(false)));
    assert!(!app.auto_compaction_off_by_organisation);
}

#[test]
fn session_error_clears_busy_and_toasts_the_message() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    assert!(app.is_current_busy());
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.turn.failed","workspace":null,"data":{"error":{"code":"turn_failed","message":"Daily token limit reached"},"sessionId":"ses_1"}}"#),
    ));
    assert!(!app.is_current_busy());
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("Daily token limit reached")
    );
}

#[test]
fn quota_exceeded_session_error_toasts_the_limit_and_reset() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.turn.failed","workspace":null,"data":{"error":{"code":"quota_exceeded","message":"Usage limit reached: the \"Team cap\" token limit has been exceeded. It resets at 2026-08-30 00:00 UTC."},"sessionId":"ses_1"}}"#),
    ));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(
            "Usage limit reached: the \"Team cap\" token limit has been exceeded. It resets at 2026-08-30 00:00 UTC."
        )
    );
}

#[test]
fn submitting_while_busy_enqueues_instead_of_sending() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert_eq!(app.queued_count(), 1);
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn tab_outside_a_completion_neither_sends_nor_queues() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "tabbed".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Tab));
    assert!(effect.is_none());
    assert_eq!(app.queued_count(), 0);
    assert_eq!(app.composer.lines().join("\n"), "tabbed");
}

#[test]
fn going_idle_auto_submits_the_queued_message() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 1);
    let effect = app.apply(status_event("ses_1", "idle"));
    assert!(matches!(effect, Some(Effect::SendPrompt { text, .. }) if text == "hello"));
    assert_eq!(app.queued_count(), 0);
    assert!(app.is_current_busy());
}

#[test]
fn a_safe_boundary_tick_injects_a_queued_message_as_steer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "steer me".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 1);
    let effect = app.apply(status_event("ses_1", "busy"));
    assert!(matches!(effect, Some(Effect::Steer { text, .. }) if text == "steer me"));
    assert_eq!(app.queued_count(), 0);
}

#[test]
fn a_background_sessions_status_does_not_drain_the_current_queue() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "queued".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 1);
    let effect = app.apply(status_event("ses_2", "busy"));
    assert!(effect.is_none());
    assert_eq!(app.queued_count(), 1);
}

#[test]
fn the_steering_guard_prevents_concurrent_steers() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "one".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    for ch in "two".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 2);
    let first = app.apply(status_event("ses_1", "busy"));
    assert!(matches!(first, Some(Effect::Steer { text, .. }) if text == "one"));
    let blocked = app.apply(status_event("ses_1", "busy"));
    assert!(blocked.is_none());
    assert_eq!(app.queued_count(), 1);
    app.apply(AppEvent::SteerDone);
    let second = app.apply(status_event("ses_1", "busy"));
    assert!(matches!(second, Some(Effect::Steer { text, .. }) if text == "two"));
}

#[test]
fn switching_to_another_session_clears_the_queue() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1"), session("ses_2")]));
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "queued".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 1);
    app.open_session("ses_2".into());
    assert_eq!(app.queued_count(), 0);
}

#[test]
fn a_failed_steer_requeues_at_the_back() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.message_queue = vec!["B".into()];
    app.steering = true;
    app.apply(AppEvent::RequeueMessage("A".into()));
    assert_eq!(app.message_queue, vec!["B".to_string(), "A".to_string()]);
    assert!(!app.steering);
}

#[test]
fn a_prompt_that_never_reached_the_engine_clears_busy_and_restores_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.busy.insert(String::from("ses_1"));
    app.apply(AppEvent::PromptSendFailed(
        "ses_1".into(),
        "hello there".into(),
    ));
    assert!(!app.session_is_busy("ses_1"));
    assert_eq!(app.composer.lines().join("\n"), "hello there");
}

#[test]
fn a_prompt_send_failure_for_a_session_no_longer_open_is_requeued_instead_of_lost() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.busy.insert(String::from("ses_2"));
    app.apply(AppEvent::PromptSendFailed(
        "ses_2".into(),
        "hello there".into(),
    ));
    assert!(!app.session_is_busy("ses_2"));
    assert_eq!(app.queued_messages(), &["hello there".to_string()]);
    assert!(
        app.composer.lines().iter().all(|line| line.is_empty()),
        "the composer shows ses_1, not the session the failed send belonged to"
    );
}

#[test]
fn a_shell_command_that_never_reached_the_engine_clears_busy_and_restores_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.busy.insert(String::from("ses_1"));
    app.apply(AppEvent::ShellSendFailed("ses_1".into(), "ls -la".into()));
    assert!(!app.session_is_busy("ses_1"));
    assert!(app.shell_mode);
    assert_eq!(app.composer.lines().join("\n"), "ls -la");
}
