use super::*;

#[test]
fn a_slash_command_that_never_reached_the_engine_restores_the_composer_and_toasts() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::RunCommandFailed(
        "ses_1".into(),
        "meme".into(),
        "cats".into(),
    ));
    assert_eq!(app.composer.lines().join("\n"), "/meme cats");
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("couldn't run /meme — try again")
    );
}

#[test]
fn a_slash_command_with_no_arguments_restores_the_composer_without_a_trailing_space() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::RunCommandFailed(
        "ses_1".into(),
        "review".into(),
        String::new(),
    ));
    assert_eq!(app.composer.lines().join("\n"), "/review");
}

#[test]
fn up_arrow_on_empty_composer_retracts_the_latest_queued_message() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    app.focus = Focus::Composer;
    for ch in "queued text".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.queued_count(), 1);
    assert_eq!(app.composer.lines().join("\n"), "");
    app.apply(key(KeyCode::Up));
    assert_eq!(app.queued_count(), 0);
    assert_eq!(app.composer.lines().join("\n"), "queued text");
}

#[test]
fn escape_clears_a_draft_and_never_leaves_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "half typed".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Esc));
    assert_eq!(app.composer.lines().join("\n"), "");
    assert_eq!(app.focus, Focus::Composer);
    app.apply(key(KeyCode::Esc));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn sending_a_prompt_marks_the_session_busy() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "go".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert!(app.is_current_busy());
}

#[test]
fn f2_in_the_switcher_opens_a_rename_prompt_for_the_highlighted_row() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_a"), session("ses_b")]));
    app.dispatch_command("resume");
    assert!(matches!(app.overlay, Some(Overlay::Sessions(_))));
    app.apply(key(KeyCode::F(2)));
    assert!(matches!(app.overlay, Some(Overlay::Prompt(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RenameSession { session_id, .. }) if session_id == "ses_a")
    );
}

#[test]
fn ctrl_d_in_the_switcher_asks_to_confirm_deleting_the_highlighted_row() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_a"), session("ses_b")]));
    app.dispatch_command("resume");
    app.apply(key(KeyCode::Down));
    app.apply(ctrl(KeyCode::Char('d')));
    assert!(matches!(app.overlay, Some(Overlay::Confirm(_))));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(effect, Some(Effect::DeleteSession { session_id }) if session_id == "ses_b"));
}

#[test]
fn model_picker_groups_by_provider_and_tags_tiers() {
    let mut app = AppState::new();
    let list = ellmgate_client::testing::catalog_named(&[(
        "anthropic",
        "Anthropic",
        &["claude-haiku", "claude-opus"] as &[&str],
    )]);
    app.apply(AppEvent::Providers(list));
    app.open_model_picker();
    let Some(Overlay::Models(picker)) = &app.overlay else {
        panic!("expected model picker");
    };
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.label == "Anthropic" && !item.selectable)
    );
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.label == "claude-haiku" && item.detail == "[Fast]")
    );
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.label == "claude-opus" && item.detail == "[Powerful]")
    );
}

#[test]
fn checkpoint_command_prompts_for_a_name_at_the_last_user_message() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "ses_1");
    let effect = app.dispatch_command("checkpoint");
    assert!(effect.is_none());
    match &app.overlay {
        Some(Overlay::Prompt(state)) => {
            assert!(matches!(
                state.action,
                PromptAction::CreateCheckpoint { ref message_id, .. } if message_id == "msg_u"
            ));
        }
        _ => panic!("expected a checkpoint name prompt"),
    }
    for ch in "before refactor".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::CreateCheckpoint { session_id, name, .. }) if session_id == "ses_1" && name == "before refactor")
    );
}

#[test]
fn rewind_opens_the_checkpoint_picker_and_enter_confirms_restore() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "ses_1");
    let effect = app.dispatch_command("rewind");
    assert!(
        matches!(effect, Some(Effect::LoadCheckpoints { session_id }) if session_id == "ses_1")
    );
    let checkpoints: Vec<Checkpoint> = serde_json::from_str(
        r#"[{"id":"chk_1","sessionId":"ses_1","snapshotRef":"h","messageId":"msg_u","name":"snapshot A","createdAt":"1970-01-01T00:00:00.001Z"}]"#,
    )
    .unwrap();
    app.apply(AppEvent::Checkpoints("ses_1".into(), checkpoints));
    assert!(matches!(app.overlay, Some(Overlay::Checkpoints(_))));
    app.apply(key(KeyCode::Enter));
    assert!(matches!(app.overlay, Some(Overlay::Confirm(_))));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::RestoreCheckpoint { session_id, checkpoint_id }) if session_id == "ses_1" && checkpoint_id == "chk_1")
    );
}

#[test]
fn ctrl_d_in_the_checkpoint_picker_confirms_deletion() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "ses_1");
    app.dispatch_command("rewind");
    let checkpoints: Vec<Checkpoint> = serde_json::from_str(
        r#"[{"id":"chk_1","sessionId":"ses_1","snapshotRef":"h","messageId":"msg_u","name":"A","createdAt":"1970-01-01T00:00:00.001Z"}]"#,
    )
    .unwrap();
    app.apply(AppEvent::Checkpoints("ses_1".into(), checkpoints));
    app.apply(ctrl(KeyCode::Char('d')));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::DeleteCheckpoint { checkpoint_id, .. }) if checkpoint_id == "chk_1")
    );
}

#[test]
fn checkpoints_for_a_different_session_are_ignored() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "ses_1");
    let checkpoints: Vec<Checkpoint> = serde_json::from_str(
        r#"[{"id":"chk_1","sessionId":"ses_other","snapshotRef":"h","messageId":"m","name":"A","createdAt":"1970-01-01T00:00:00.001Z"}]"#,
    )
    .unwrap();
    app.apply(AppEvent::Checkpoints("ses_other".into(), checkpoints));
    assert!(app.overlay.is_none());
}

#[test]
fn pasted_text_normalises_crlf_to_lf() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(AppEvent::Input(Event::Paste("a\r\nb".into())));
    assert_eq!(app.composer.lines(), &["a", "b"]);
}

#[test]
fn a_large_paste_is_summarised_and_expanded_on_submit() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(AppEvent::Input(Event::Paste(
        "line1\r\nline2\r\nline3\r\nline4".into(),
    )));
    assert_eq!(app.composer.lines().join("\n"), "[Pasted ~4 lines] ");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { text, .. }) if text == "line1\nline2\nline3\nline4")
    );
}

#[test]
fn message_errors_become_notifications_and_opening_marks_them_read() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let event = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.changed","workspace":null,"data":{"message":{"id":"m1","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"error":{"code":"turn_failed","message":"rate limited"},"blocks":[]}}}"#,
    ));
    app.apply(event);
    assert_eq!(app.unread_notifications(), 1);
    let dup = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.changed","workspace":null,"data":{"message":{"id":"m1","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"error":{"code":"turn_failed","message":"rate limited"},"blocks":[]}}}"#,
    ));
    app.apply(dup);
    assert_eq!(app.unread_notifications(), 1);
    app.dispatch_command("notifications");
    assert!(matches!(app.overlay, Some(Overlay::Info { .. })));
    assert_eq!(app.unread_notifications(), 0);
}

#[test]
fn a_gateway_401_on_a_community_session_prompts_reauth_instead_of_a_toast() {
    let mut app = AppState::new();
    app.auth_config = Some(community_config());
    open(&mut app, "ses_1");
    let event = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.changed","workspace":null,"data":{"message":{"id":"m1","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"error":{"code":"provider_auth_failed","message":"Your session has expired. Sign in again to continue."},"blocks":[]}}}"#,
    ));
    app.apply(event);
    assert_eq!(
        app.unread_notifications(),
        0,
        "an auth failure should route to a login prompt, not a dismissible toast"
    );
    assert!(matches!(app.auth_state, AuthState::ReauthInProgress { .. }));
    assert!(app.reauth_pending);
    app.apply(AppEvent::Tick);
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
    assert!(!app.reauth_pending);
}

#[test]
fn a_gateway_401_on_an_enterprise_session_prompts_reauth_with_the_right_reason() {
    let mut app = AppState::new();
    app.auth_config = Some(AuthConfig {
        admin_console_url: "http://localhost:5000".into(),
        idp_type: IdpType::Oidc,
        client_id: "ellmgate-tui".into(),
        discovery_url: Some("http://localhost:5000/.well-known/openid-configuration".into()),
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://localhost:19284/auth/callback".into(),
        token_exchange: None,
    });
    open(&mut app, "ses_1");
    let event = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.changed","workspace":null,"data":{"message":{"id":"m1","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"error":{"code":"provider_auth_failed","message":"Your session has expired. Sign in again to continue."},"blocks":[]}}}"#,
    ));
    app.apply(event);
    assert_eq!(
        app.auth_state,
        AuthState::ReauthInProgress {
            reason: "session expired".into()
        }
    );
    assert!(app.reauth_pending);
}

#[test]
fn an_mcp_inventory_event_replaces_the_whole_picture_not_two_counters() {
    let mut app = AppState::new();
    assert!(app.mcp.is_none());
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&serde_json::json!({
            "generation": 1,
            "maxAgeSeconds": 300,
            "ageMs": 5,
            "stale": false,
            "servers": [
                {
                    "serverName": "github",
                    "status": "connected",
                    "toolCount": 3
                },
                {
                    "serverName": "jira",
                    "status": "needs_authorization",
                    "toolCount": 0
                }
            ],
            "tools": [],
            "serversPendingAuthorization": [],
            "loaded": true
        })),
    )));
    let inventory = app.mcp.as_ref().expect("the inventory is stored");
    assert_eq!(inventory.servers.len(), 2);
    assert_eq!(
        inventory.state_of("jira"),
        Some(crate::mcp::McpState::NeedsAuth)
    );
    assert_eq!(
        inventory.state_of("github"),
        Some(crate::mcp::McpState::Ready)
    );
}

#[test]
fn pasting_a_local_image_path_attaches_it_as_a_mention() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(AppEvent::Input(Event::Paste("./pics/photo.png".into())));
    assert_eq!(app.composer.lines().join(""), "./pics/photo.png ");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { mentions, .. }) if mentions.contains(&"./pics/photo.png".to_string()))
    );
}

#[test]
fn a_short_paste_is_inserted_verbatim() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(AppEvent::Input(Event::Paste("hello world".into())));
    assert_eq!(app.composer.lines().join("\n"), "hello world");
}

#[test]
fn permission_replied_over_sse_removes_the_queued_permission() {
    let mut app = AppState::new();
    app.apply(perm_asked("perm_1", "ses_1"));
    assert_eq!(app.permissions.len(), 1);
    let replied = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"approval.resolved","workspace":null,"data":{"sessionId":"ses_1","approvalId":"perm_1","decision":"allow_once"}}"#,
    ));
    app.apply(replied);
    assert!(app.permissions.is_empty());
}

#[test]
fn question_replied_over_sse_removes_the_queued_question() {
    let mut app = AppState::new();
    let asked = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"question.requested","workspace":null,"data":{"question":{"id":"q_1","sessionId":"ses_1","items":[{"text":"Pick","heading":"H","choices":[{"label":"A","description":""}],"allowMultiple":false,"allowCustom":false}]}}}"#,
    ));
    app.apply(asked);
    assert_eq!(app.questions.len(), 1);
    let replied = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"question.dismissed","workspace":null,"data":{"sessionId":"ses_1","questionId":"q_1"}}"#,
    ));
    app.apply(replied);
    assert!(app.questions.is_empty());
}

#[test]
fn pasting_into_a_rename_prompt_appends_text() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("rename");
    app.apply(key(KeyCode::Backspace));
    app.apply(AppEvent::Input(Event::Paste("Renamed\r\nx".into())));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::RenameSession { title, .. }) if title == "Renamedx"));
}

#[test]
fn a_submit_during_a_session_reload_does_not_send_to_the_outgoing_session() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Sessions(vec![session("ses_1"), session("ses_2")]));
    app.open_session_switcher();
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Enter));
    app.focus = Focus::Composer;
    for ch in "wrong target".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert_eq!(app.composer.lines().join("\n"), "wrong target");
}

#[test]
fn slash_command_copies_the_last_assistant_message() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    let effect = app.dispatch_command("copy");
    assert!(matches!(effect, Some(Effect::CopyToClipboard { text }) if text == "the answer is 42"));
}

#[test]
fn slash_command_toggles_mouse_capture_off_then_back_on() {
    let mut app = AppState::new();
    assert!(app.mouse_capture_enabled);

    let effect = app.dispatch_command("mouse");
    assert!(!app.mouse_capture_enabled);
    assert!(matches!(effect, Some(Effect::SetMouseCapture(false))));

    let effect = app.dispatch_command("mouse");
    assert!(app.mouse_capture_enabled);
    assert!(matches!(effect, Some(Effect::SetMouseCapture(true))));
}

#[test]
fn slash_mouse_toggles_mouse_capture_and_reports_the_new_state() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/mouse".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(!app.mouse_capture_enabled);
    assert!(matches!(effect, Some(Effect::SetMouseCapture(false))));
    let toast = app.toast.as_ref().expect("toggling should surface a toast");
    assert!(toast.text.contains("mouse capture off"));
}

#[test]
fn slash_command_enters_selection_mode_and_y_commits_a_copy() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");

    app.dispatch_command("select");
    materialize_selection(&mut app);
    assert!(app.transcript.as_ref().unwrap().selection_active());

    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        !app.transcript.as_ref().unwrap().selection_active(),
        "commit exits selection mode"
    );
    match effect {
        Some(Effect::CopyToClipboard { text }) => {
            assert!(text.contains("the answer is 42"), "{text:?}");
        }
        _ => panic!("expected Effect::CopyToClipboard"),
    }
    let toast = app.toast.as_ref().expect("commit should surface a toast");
    assert!(toast.text.contains("copying selection"), "{}", toast.text);
}

#[test]
fn ctrl_c_copies_an_active_selection_without_arming_quit() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.dispatch_command("select");
    materialize_selection(&mut app);
    let effect = app.apply(ctrl(KeyCode::Char('c')));
    assert!(
        matches!(effect, Some(Effect::CopyToClipboard { text }) if text.contains("the answer is 42"))
    );
    assert!(!app.quit_armed);
    assert!(!app.should_quit);
}

#[test]
fn mouse_drag_selects_text_and_ctrl_c_copies_it() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    let area = ratatui::layout::Rect::new(10, 4, 80, 20);
    app.transcript.as_mut().unwrap().set_viewport_area(area);
    materialize_selection(&mut app);
    let mouse = |kind, column, row| {
        AppEvent::Input(Event::Mouse(MouseEvent {
            kind,
            column,
            row,
            modifiers: KeyModifiers::empty(),
        }))
    };
    app.apply(mouse(MouseEventKind::Down(MouseButton::Left), 11, 5));
    app.apply(mouse(MouseEventKind::Drag(MouseButton::Left), 30, 9));
    app.apply(mouse(MouseEventKind::Up(MouseButton::Left), 30, 9));
    materialize_selection(&mut app);
    assert_eq!(app.focus, Focus::Composer);
    let expected = app.transcript.as_ref().unwrap().selected_text().unwrap();
    assert!(expected.contains("hi"));
    let effect = app.apply(ctrl(KeyCode::Char('c')));
    assert!(matches!(effect, Some(Effect::CopyToClipboard { text }) if text == expected));
    assert!(!app.quit_armed);
}

#[test]
fn typing_after_a_mouse_selection_still_reaches_the_prompt() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    let area = ratatui::layout::Rect::new(10, 4, 80, 20);
    app.transcript.as_mut().unwrap().set_viewport_area(area);
    materialize_selection(&mut app);
    let mouse = |kind, column, row| {
        AppEvent::Input(Event::Mouse(MouseEvent {
            kind,
            column,
            row,
            modifiers: KeyModifiers::empty(),
        }))
    };
    app.apply(mouse(MouseEventKind::Down(MouseButton::Left), 11, 5));
    app.apply(mouse(MouseEventKind::Drag(MouseButton::Left), 30, 9));
    app.apply(mouse(MouseEventKind::Up(MouseButton::Left), 30, 9));
    materialize_selection(&mut app);
    assert!(app.transcript.as_ref().unwrap().selection_active());
    for c in "next".chars() {
        app.apply(key(KeyCode::Char(c)));
    }
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.composer.lines().join("\n"), "next");
    app.apply(key(KeyCode::Esc));
    assert!(!app.transcript.as_ref().unwrap().selection_active());
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.composer.lines().join("\n"), "next");
}

#[test]
fn mouse_input_cannot_scroll_behind_an_overlay_or_outside_the_transcript() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.transcript
        .as_mut()
        .unwrap()
        .set_viewport_area(ratatui::layout::Rect::new(0, 0, 40, 10));
    app.overlay = Some(Overlay::Help);
    app.apply(mouse_scroll(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 0);
    app.overlay = None;
    app.transcript
        .as_mut()
        .unwrap()
        .set_viewport_area(ratatui::layout::Rect::new(10, 4, 40, 10));
    app.apply(mouse_scroll(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 0);
}

#[test]
fn right_click_copies_a_mouse_selection_only_inside_the_transcript() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.transcript
        .as_mut()
        .unwrap()
        .set_viewport_area(ratatui::layout::Rect::new(10, 4, 80, 24));
    materialize_selection(&mut app);
    let mouse = |kind, column, row| {
        AppEvent::Input(Event::Mouse(MouseEvent {
            kind,
            column,
            row,
            modifiers: KeyModifiers::empty(),
        }))
    };
    assert!(
        app.apply(mouse(MouseEventKind::Down(MouseButton::Right), 11, 5))
            .is_none()
    );
    app.apply(mouse(MouseEventKind::Down(MouseButton::Left), 11, 5));
    app.apply(mouse(MouseEventKind::Drag(MouseButton::Left), 30, 9));
    app.apply(mouse(MouseEventKind::Up(MouseButton::Left), 30, 9));
    materialize_selection(&mut app);
    let expected = app.transcript.as_ref().unwrap().selected_text().unwrap();
    app.overlay = Some(Overlay::Help);
    assert!(
        app.apply(mouse(MouseEventKind::Down(MouseButton::Right), 11, 5))
            .is_none()
    );
    app.overlay = None;
    assert!(
        app.apply(mouse(MouseEventKind::Down(MouseButton::Right), 0, 0))
            .is_none()
    );
    let effect = app.apply(mouse(MouseEventKind::Down(MouseButton::Right), 11, 5));
    assert!(matches!(effect, Some(Effect::CopyToClipboard { text }) if text == expected));
    assert!(!app.transcript.as_ref().unwrap().selection_active());
    assert!(
        app.apply(mouse(MouseEventKind::Up(MouseButton::Right), 11, 5))
            .is_none()
    );
}

#[test]
fn selection_mode_esc_cancels_without_copying() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.dispatch_command("select");
    materialize_selection(&mut app);
    assert!(app.transcript.as_ref().unwrap().selection_active());

    let effect = app.apply(key(KeyCode::Esc));
    assert!(effect.is_none());
    assert!(!app.transcript.as_ref().unwrap().selection_active());
    let toast = app.toast.as_ref().expect("cancel should surface a toast");
    assert!(toast.text.contains("cancelled"), "{}", toast.text);
}

#[test]
fn selection_mode_q_cancels_instead_of_quitting_the_app() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.dispatch_command("select");
    materialize_selection(&mut app);

    app.apply(key(KeyCode::Char('q')));
    assert!(
        !app.should_quit,
        "q while selecting must cancel the selection, not quit the app"
    );
    assert!(!app.transcript.as_ref().unwrap().selection_active());
}

#[test]
fn selection_mode_j_k_g_reuse_the_normal_scroll_keys_to_move_the_selection_cursor() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.dispatch_command("select");
    materialize_selection(&mut app);

    app.apply(key(KeyCode::Char('g')));
    let (start_after_top, _) = app.transcript.as_ref().unwrap().selection_range().unwrap();
    assert_eq!(start_after_top, 0);

    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::CopyToClipboard { text }) if text.contains("hi") && text.contains("the answer is 42"))
    );
}

#[test]
fn slash_select_enters_selection_mode() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/select".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    materialize_selection(&mut app);
    assert!(app.transcript.as_ref().unwrap().selection_active());
}

#[test]
fn slash_copy_all_copies_the_transcript_markdown() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/copy-all".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    match effect {
        Some(Effect::CopyToClipboard { text }) => {
            assert!(text.contains("## user"));
            assert!(text.contains("## assistant"));
            assert!(text.contains("the answer is 42"));
        }
        _ => panic!("expected a clipboard copy"),
    }
}

#[test]
fn slash_command_opens_export_options_then_enter_exports() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    let effect = app.dispatch_command("export");
    assert!(effect.is_none());
    assert!(matches!(app.overlay, Some(Overlay::Export(_))));
    let effect = app.apply(key(KeyCode::Enter));
    match effect {
        Some(Effect::ExportTranscript { path, markdown, .. }) => {
            assert!(path.ends_with(".md"));
            assert!(markdown.contains("# Session ses_1"));
        }
        _ => panic!("expected an export effect"),
    }
}

#[test]
fn export_options_toggle_reasoning_and_tools() {
    let mut app = AppState::new();
    open_with_reply(&mut app, "ses_1");
    app.dispatch_command("export");
    assert!(matches!(app.overlay, Some(Overlay::Export(_))));
    app.apply(key(KeyCode::Tab));
    app.apply(key(KeyCode::Char(' ')));
    if let Some(Overlay::Export(state)) = &app.overlay {
        assert!(!state.include_tools);
    } else {
        panic!("expected export overlay");
    }
}
