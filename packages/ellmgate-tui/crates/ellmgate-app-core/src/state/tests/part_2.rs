use super::*;

#[test]
fn escape_and_backspace_leave_shell_mode_without_running() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(key(KeyCode::Char('!')));
    assert!(app.shell_mode);
    app.apply(key(KeyCode::Esc));
    assert!(!app.shell_mode);

    app.apply(key(KeyCode::Char('!')));
    assert!(app.shell_mode);
    let effect = app.apply(key(KeyCode::Backspace));
    assert!(effect.is_none());
    assert!(!app.shell_mode);
}

#[test]
fn bang_only_enters_shell_mode_at_the_start_of_an_empty_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "echo ".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Char('!')));
    assert!(!app.shell_mode);
    assert_eq!(app.composer.lines().join(""), "echo !");
}

#[test]
fn tab_with_a_draft_cycles_the_agent_and_keeps_the_draft_and_focus() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.agents = vec![
        agent("build", "primary", false),
        agent("plan", "primary", false),
    ];
    app.focus = Focus::Composer;
    app.selected_agent = Some("build".into());
    for ch in "hi".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.composer.lines().join(""), "hi");
}

#[test]
fn tab_while_busy_with_an_empty_composer_switches_agent_and_stays_in_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.agents = vec![
        agent("build", "primary", false),
        agent("plan", "primary", false),
    ];
    app.focus = Focus::Composer;
    app.selected_agent = Some("build".into());
    app.busy.insert(String::from("ses_1"));
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
}

#[test]
fn escape_on_an_empty_composer_stays_in_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(key(KeyCode::Esc));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn tab_from_the_transcript_returns_to_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Transcript;
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn page_keys_scroll_the_transcript_without_leaving_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.transcript
        .as_mut()
        .unwrap()
        .set_viewport_area(ratatui::layout::Rect::new(0, 0, 40, 10));
    app.apply(key(KeyCode::PageUp));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 10);
    app.apply(key(KeyCode::PageDown));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 0);
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn slash_command_cycles_recent_models() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.prefs.recent_models = vec![
        ("anthropic".into(), "claude".into()),
        ("openai".into(), "gpt".into()),
    ];
    app.selected_model = Some(("anthropic".into(), "claude".into()));
    app.dispatch_command("next-model");
    assert_eq!(app.selected_model, Some(("openai".into(), "gpt".into())));
    app.dispatch_command("next-model");
    assert_eq!(
        app.selected_model,
        Some(("anthropic".into(), "claude".into()))
    );
}

#[test]
fn slash_command_creates_a_new_session() {
    let mut app = AppState::new();
    let effect = app.dispatch_command("new");
    assert!(matches!(effect, Some(Effect::CreateSession)));
}

#[test]
fn slash_command_interrupts_the_open_session() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.dispatch_command("interrupt");
    assert!(matches!(effect, Some(Effect::AbortSession { session_id }) if session_id == "ses_1"));
}

#[test]
fn creating_a_session_opens_it_and_targets_the_composer() {
    let mut app = AppState::new();
    let session: AgentSession = serde_json::from_str(
        r#"{"id":"ses_new","workspaceId":"w","workspacePath":"/w","slug":"s","title":"","engineVersion":"0.1.0","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z"}"#,
    )
    .unwrap();
    let effect = app.apply(AppEvent::SessionCreated(session));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "ses_new"));
    assert_eq!(app.sessions.first().map(|s| s.id.as_str()), Some("ses_new"));
    app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn events_during_the_load_window_are_buffered_and_replayed() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(part_event("ses_1"));
    assert!(app.transcript.is_none());
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    let transcript = app.transcript.as_ref().unwrap();
    assert_eq!(transcript.messages.len(), 1);
    assert_eq!(transcript.messages[0].first_text(), Some("streamed"));
}

#[test]
fn a_superseded_transcript_load_is_ignored() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    app.apply(key(KeyCode::Enter));
    app.selected = 1;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("a".into(), Vec::new()));
    assert!(app.transcript.is_none());
    app.apply(AppEvent::TranscriptLoaded("b".into(), Vec::new()));
    assert_eq!(app.transcript.as_ref().unwrap().session_id, "b");
}

#[test]
fn reconnect_triggers_a_resync_of_the_open_transcript() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    let effect = app.apply(AppEvent::Conn(ConnState::Connected));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "ses_1"));
}

#[test]
fn a_resync_request_from_the_engine_reloads_the_open_transcript() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    let resync = ellmgate_engine_api::EngineEvent::StreamResyncRequired(
        ellmgate_engine_api::event_data::StreamResyncRequiredEvent {},
    );
    let effect = app.apply(AppEvent::Server(resync));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "ses_1"));
    assert_eq!(app.loading.as_deref(), Some("ses_1"));
}

#[test]
fn resync_after_a_reconnect_clears_busy_when_the_turn_actually_finished_offline() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    app.busy.insert(String::from("ses_1"));
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    app.apply(AppEvent::Conn(ConnState::Connected));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:00.002Z","blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert!(
        !app.session_is_busy("ses_1"),
        "the turn completed while we were disconnected -- resyncing must not leave the composer stuck on 'responding' forever"
    );
}

#[test]
fn resync_after_a_reconnect_keeps_busy_when_the_turn_is_still_genuinely_in_flight() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    app.busy.insert(String::from("ses_1"));
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    app.apply(AppEvent::Conn(ConnState::Connected));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert!(
        app.session_is_busy("ses_1"),
        "an assistant message with no completion time is a genuinely still-open turn"
    );
}

#[test]
fn a_stale_open_turn_left_by_a_crashed_engine_process_self_heals_and_flushes_the_queue() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert!(
        app.session_is_busy("ses_1"),
        "loading a session whose last message never completed looks in-flight from the transcript alone"
    );
    app.focus = Focus::Composer;
    for ch in "resume please".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(
        app.queued_count(),
        1,
        "a send while apparently-busy queues instead of sending"
    );
    let effect = app.apply(AppEvent::LiveBusyChecked(String::from("ses_1"), false));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { text, .. }) if text == "resume please"),
        "the engine's own live registry is empty after a restart -- no crashed turn can still be \
         running, so the stale busy flag must clear and flush the message the user was stuck queueing behind it"
    );
    assert_eq!(app.queued_count(), 0);
    assert!(
        app.session_is_busy("ses_1"),
        "flushing the queue immediately starts a brand new turn, which is genuinely busy again"
    );
}

#[test]
fn live_busy_check_clears_a_stale_busy_flag_with_nothing_queued() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    let effect = app.apply(AppEvent::LiveBusyChecked(String::from("ses_1"), false));
    assert!(effect.is_none(), "no queued message to flush");
    assert!(!app.session_is_busy("ses_1"));
}

#[test]
fn live_busy_check_leaves_a_genuinely_in_flight_turn_alone() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    let effect = app.apply(AppEvent::LiveBusyChecked(String::from("ses_1"), true));
    assert!(effect.is_none());
    assert!(
        app.session_is_busy("ses_1"),
        "the engine confirmed the turn is genuinely still running"
    );
}

#[test]
fn live_busy_check_is_a_no_op_for_a_session_that_was_never_busy() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.apply(AppEvent::LiveBusyChecked(String::from("ses_1"), false));
    assert!(effect.is_none());
    assert!(!app.session_is_busy("ses_1"));
}

#[test]
fn resync_after_a_reconnect_clears_busy_when_the_turn_errored_offline() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    app.busy.insert(String::from("ses_1"));
    app.retry = Some(RetryStatus {
        attempt: 2,
        message: String::from("stale"),
        next_ms: Some(1),
    });
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    app.apply(AppEvent::Conn(ConnState::Connected));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:00.002Z","error":{"code":"turn_failed","message":"rate limited"},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert!(!app.session_is_busy("ses_1"));
    assert!(
        app.retry.is_none(),
        "a stale retry countdown from before the drop must not linger once we know the turn actually errored out"
    );
}

#[test]
fn permission_asked_queues_and_swallows_navigation() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    app.apply(perm_asked("perm_1", "ses_1"));
    assert_eq!(app.permissions.len(), 1);
    app.apply(key(KeyCode::Down));
    assert_eq!(app.selected, 0);
}

#[test]
fn permission_asked_and_replied_do_not_evict_the_transcripts_render_cache() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m1","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:00.002Z","blocks":[{"id":"p1","sessionId":"ses_1","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"ls"},"output":"","title":"","metadata":{"kind":"shell","output":"a","exitCode":0,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    materialize_selection(&mut app);
    assert!(app.transcript.as_ref().unwrap().is_part_cached("p1"));
    app.apply(perm_asked("perm_1", "ses_1"));
    assert!(
        app.transcript.as_ref().unwrap().is_part_cached("p1"),
        "a permission ask must not force a full transcript re-render on every tool call -- the \
         newly pending part alone re-renders live via pending_call_id, independent of the cache"
    );
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"approval.resolved","workspace":null,"data":{"sessionId":"ses_1","approvalId":"perm_1","decision":"allow_once"}}"#),
    ));
    assert!(
        app.transcript.as_ref().unwrap().is_part_cached("p1"),
        "a permission reply must not evict the cache either -- the real content update, if any, \
         arrives separately as its own part.updated event"
    );
}

#[test]
fn answering_a_permission_emits_respond_and_dequeues() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, permission_id, .. }) if decision == ApprovalDecisionKind::AllowOnce && permission_id == "perm_1")
    );
    assert!(app.permissions.is_empty());
}

#[test]
fn allow_always_requires_a_confirmation_stage_when_patterns_exist() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    let first = app.apply(key(KeyCode::Char('a')));
    assert!(first.is_none());
    assert!(matches!(
        app.permission_stage,
        PermissionStage::ConfirmAlways
    ));
    assert_eq!(app.permissions.len(), 1);
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, .. }) if decision == ApprovalDecisionKind::AllowAlways)
    );
    assert!(app.permissions.is_empty());
}

#[test]
fn reject_with_guidance_sends_the_typed_reason() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    assert!(app.apply(key(KeyCode::Char('d'))).is_none());
    assert!(matches!(
        app.permission_stage,
        PermissionStage::Reject { .. }
    ));
    for ch in "use the api".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    match effect {
        Some(Effect::RespondPermission {
            decision, message, ..
        }) => {
            assert_eq!(decision, ApprovalDecisionKind::Deny);
            assert_eq!(message.as_deref(), Some("use the api"));
        }
        _ => panic!("expected a reject with a message"),
    }
}

#[test]
fn reject_answers_and_replied_event_clears_the_prompt() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    let effect = app.apply(key(KeyCode::Char('n')));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, .. }) if decision == ApprovalDecisionKind::Deny)
    );
    app.apply(perm_asked("perm_2", "ses_1"));
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"approval.resolved","workspace":null,"data":{"sessionId":"ses_1","approvalId":"perm_2","decision":"allow_once"}}"#),
    ));
    assert!(app.permissions.is_empty());
}

#[test]
fn duplicate_permission_asked_is_not_double_queued() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(perm_asked("perm_1", "ses_1"));
    assert_eq!(app.permissions.len(), 1);
}

#[test]
fn arrow_keys_move_the_ask_stage_selection_and_wrap_in_both_directions() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    assert_eq!(app.permission_selected, 0);
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 1);
    app.apply(key(KeyCode::Char('j')));
    assert_eq!(app.permission_selected, 2);
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 3);
    app.apply(key(KeyCode::Down));
    assert_eq!(
        app.permission_selected, 0,
        "should wrap past the last option"
    );
    app.apply(key(KeyCode::Up));
    assert_eq!(
        app.permission_selected, 3,
        "should wrap backwards past the first option"
    );
    app.apply(key(KeyCode::Char('k')));
    assert_eq!(app.permission_selected, 2);
}

#[test]
fn enter_confirms_whichever_ask_option_is_currently_selected() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, .. }) if decision == ApprovalDecisionKind::Deny),
        "Enter should confirm the highlighted option (reject), not default to allow"
    );
}

#[test]
fn enter_on_the_always_option_opens_the_confirm_stage_with_selection_reset() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert!(matches!(
        app.permission_stage,
        PermissionStage::ConfirmAlways
    ));
    assert_eq!(
        app.permission_selected, 0,
        "entering a new stage should reset the cursor to the first (safest) option"
    );
}

#[test]
fn arrow_keys_toggle_the_confirm_always_stage_between_its_two_options() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(key(KeyCode::Char('a')));
    assert!(matches!(
        app.permission_stage,
        PermissionStage::ConfirmAlways
    ));
    assert_eq!(app.permission_selected, 0);
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 1);
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        effect.is_none(),
        "selecting 'back' must not answer the permission"
    );
    assert!(matches!(app.permission_stage, PermissionStage::Ask));
    assert_eq!(app.permission_selected, 0);
}

#[test]
fn enter_on_the_default_confirm_always_selection_still_confirms_always() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(key(KeyCode::Char('a')));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, .. }) if decision == ApprovalDecisionKind::AllowAlways)
    );
}

#[test]
fn answering_a_permission_resets_the_selection_for_the_next_queued_one() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    app.apply(perm_asked("perm_2", "ses_1"));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 3);
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { decision, permission_id, .. }) if decision == ApprovalDecisionKind::Deny && permission_id == "perm_1")
    );
    assert_eq!(
        app.permissions.front().map(|p| p.id.as_str()),
        Some("perm_2")
    );
    assert_eq!(
        app.permission_selected, 0,
        "the next queued request must not inherit the previous one's cursor position"
    );
}

#[test]
fn question_asked_queues_and_answers_with_selected_label() {
    let mut app = AppState::new();
    open(&mut app, "s");
    app.apply(question_asked("q1"));
    assert_eq!(app.questions.len(), 1);
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::AnswerQuestion { request_id, answers }) if request_id == "q1" && answers == vec![vec![String::from("No")]])
    );
    assert_eq!(app.questions.len(), 1);
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    let failed = app.apply(AppEvent::QuestionDelivered {
        request_id: "q1".into(),
        accepted: false,
    });
    assert!(matches!(failed, Some(Effect::LoadQuestions(id)) if id == "s"));
    let retry = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(retry, Some(Effect::AnswerQuestion { request_id, answers }) if request_id == "q1" && answers == vec![vec![String::from("No")]])
    );
    app.apply(AppEvent::QuestionDelivered {
        request_id: "q1".into(),
        accepted: true,
    });
    assert!(app.questions.is_empty());
}

#[test]
fn question_esc_rejects() {
    let mut app = AppState::new();
    open(&mut app, "s");
    app.apply(question_asked("q1"));
    let effect = app.apply(key(KeyCode::Esc));
    assert!(matches!(effect, Some(Effect::RejectQuestion { request_id }) if request_id == "q1"));
    assert_eq!(app.questions.len(), 1);
    app.apply(AppEvent::QuestionDelivered {
        request_id: "q1".into(),
        accepted: true,
    });
    assert!(app.questions.is_empty());
}

#[test]
fn pending_questions_are_recovered_only_in_their_own_session() {
    let mut app = AppState::new();
    open(&mut app, "other");
    app.apply(question_asked("q1"));
    assert!(app.active_question().is_none());

    let AppEvent::Server(ellmgate_engine_api::EngineEvent::QuestionRequested(requested)) =
        question_asked("q2")
    else {
        panic!("expected question")
    };
    let revision = app.question_revision();
    app.apply(AppEvent::QuestionsLoaded {
        session_id: "other".into(),
        revision,
        prompts: vec![requested.question.clone()],
    });
    assert_eq!(app.questions.len(), 1);
    open(&mut app, "s");
    app.apply(AppEvent::QuestionsLoaded {
        session_id: "s".into(),
        revision,
        prompts: vec![requested.question.clone()],
    });
    assert_eq!(app.active_question().map(|q| q.id.as_str()), Some("q2"));

    app.apply(AppEvent::QuestionDelivered {
        request_id: "q2".into(),
        accepted: true,
    });
    let stale = app.apply(AppEvent::QuestionsLoaded {
        session_id: "s".into(),
        revision,
        prompts: vec![requested.question],
    });
    assert!(matches!(stale, Some(Effect::LoadQuestions(id)) if id == "s"));
    assert!(app.active_question().is_none());
}

#[test]
fn permission_modal_takes_priority_over_a_pending_question() {
    let mut app = AppState::new();
    app.apply(question_asked("q1"));
    app.apply(perm_asked("p1", "s"));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(effect, Some(Effect::RespondPermission { .. })));
    assert_eq!(app.questions.len(), 1);
}

#[test]
fn ctrl_p_opens_the_command_palette_and_new_dispatches_create() {
    let mut app = AppState::new();
    app.apply(ctrl(KeyCode::Char('p')));
    assert!(matches!(app.overlay, Some(Overlay::Commands(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::CreateSession)));
    assert!(app.overlay.is_none());
}

#[test]
fn slash_command_opens_the_session_switcher_and_enter_opens_the_choice() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_a"), session("ses_b")]));
    app.dispatch_command("resume");
    assert!(matches!(app.overlay, Some(Overlay::Sessions(_))));
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "ses_b"));
    assert!(app.overlay.is_none());
}

#[test]
fn providers_populate_models_and_the_picker_selects_one() {
    let mut app = AppState::new();
    let list = ellmgate_client::testing::catalog_named(&[(
        "anthropic",
        "Anthropic",
        &["claude-x"] as &[&str],
    )]);
    app.apply(AppEvent::Providers(list));
    assert_eq!(app.models.len(), 1);
    app.dispatch_command("model");
    assert!(matches!(app.overlay, Some(Overlay::Models(_))));
    app.apply(key(KeyCode::Enter));
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-x")))
    );
    assert!(app.overlay.is_none());
}

#[test]
fn git_branch_resolves_from_a_subdirectory_and_reports_none_outside_a_repo() {
    let root = std::env::temp_dir().join(format!("ellmgate-branch-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let git = root.join(".git");
    std::fs::create_dir_all(&git).unwrap();
    std::fs::write(git.join("HEAD"), "ref: refs/heads/feature/x\n").unwrap();
    let sub = root.join("packages").join("app");
    std::fs::create_dir_all(&sub).unwrap();

    assert_eq!(
        read_git_branch(sub.to_str().unwrap()),
        Some(String::from("feature/x"))
    );
    assert_eq!(
        read_git_branch(root.to_str().unwrap()),
        Some(String::from("feature/x"))
    );

    let outside = std::env::temp_dir().join(format!("ellmgate-nogit-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&outside);
    std::fs::create_dir_all(&outside).unwrap();
    assert_eq!(read_git_branch(outside.to_str().unwrap()), None);

    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&outside);
}

#[test]
fn providers_load_auto_selects_a_default_model_when_none_chosen() {
    let mut app = AppState::new();
    assert!(app.selected_model.is_none());
    let list = ellmgate_client::testing::catalog_named(&[(
        "openai",
        "OpenAI",
        &["gpt-5.6-luna"] as &[&str],
    )]);
    app.apply(AppEvent::Providers(list));
    assert_eq!(
        app.selected_model,
        Some((String::from("openai"), String::from("gpt-5.6-luna")))
    );
}

#[test]
fn providers_load_does_not_override_an_existing_model_selection() {
    let mut app = AppState::new();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-x")));
    let list = ellmgate_client::testing::catalog_named(&[
        ("openai", "OpenAI", &["gpt-5.6-luna"] as &[&str]),
        ("anthropic", "Anthropic", &["claude-x"] as &[&str]),
    ]);
    app.apply(AppEvent::Providers(list));
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-x")))
    );
}

#[test]
fn the_first_tab_moves_on_from_the_console_default_agent() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let mut plan = agent("plan", "primary", false);
    plan.is_default = Some(true);
    app.agents = vec![
        agent("build", "primary", false),
        plan,
        agent("review", "primary", false),
    ];
    app.focus = Focus::Composer;
    app.selected_agent = None;
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("review"));
}

#[test]
fn tab_with_a_single_agent_says_there_is_no_other_and_keeps_it() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.agents = vec![
        agent("build", "primary", false),
        agent("worker", "subagent", false),
    ];
    app.focus = Focus::Composer;
    app.selected_agent = Some("build".into());
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("build"));
}
