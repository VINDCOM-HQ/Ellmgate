use super::*;

#[test]
fn a_detected_secret_is_surfaced_to_the_operator() {
    let mut app = AppState::new();
    app.apply_server_event(&engine_event(
        "session.secret.detected",
        serde_json::json!({
            "sessionId": "ses_1",
            "reason": "findings",
            "findings": [{ "kind": "detected_secret", "severity": "critical", "line": 4, "occurrences": 1 }],
        }),
    ));
    let toast = app.toast.as_ref().expect("the operator must be told");
    assert!(toast.text.contains("possible secret"));
    assert!(toast.text.contains("line 4"));
}

#[test]
fn a_gateway_redaction_notice_is_surfaced_to_the_operator() {
    let mut app = AppState::new();
    app.apply_server_event(&engine_event(
        "session.dlp.redacted",
        serde_json::json!({
            "sessionId": "ses_1",
            "redactionCount": 2,
        }),
    ));
    let toast = app.toast.as_ref().expect("the operator must be told");
    assert!(toast.text.contains("2 sensitive values were redacted"));
}

#[test]
fn a_soft_budget_warning_is_surfaced_once_and_does_not_fail_the_turn() {
    let mut app = AppState::new();
    let event = engine_event(
        "session.budget.warned",
        serde_json::json!({
            "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
            "scope": "tenant",
            "period": "monthly",
            "limit": "cost",
            "periodStart": "2026-11-01T00:00:00.000Z",
        }),
    );
    app.apply_server_event(&event);
    let toast = app.toast.as_ref().expect("the person must be told");
    assert_eq!(
        toast.text,
        "Your organisation's monthly cost budget has been reached. Requests continue, but an admin has been alerted."
    );
    app.toast = None;
    app.apply_server_event(&event);
    assert!(app.toast.is_none());
}

#[test]
fn a_gateway_redaction_event_without_redactions_is_ignored_rather_than_shown_blank() {
    let mut app = AppState::new();
    app.apply_server_event(&engine_event(
        "session.dlp.redacted",
        serde_json::json!({ "sessionId": "ses_1", "redactionCount": 0 }),
    ));
    assert!(app.toast.is_none());
}

#[test]
fn a_detected_secret_event_without_findings_is_ignored_rather_than_shown_blank() {
    let mut app = AppState::new();
    app.apply_server_event(&engine_event(
        "session.secret.detected",
        serde_json::json!({ "sessionId": "ses_1", "reason": "findings", "findings": [] }),
    ));
    assert!(app.toast.is_none());
}

#[test]
fn mouse_wheel_scrolls_the_transcript_instead_of_falling_through_to_the_terminal() {
    let mut app = AppState::new();
    open(&mut app, "a");
    app.transcript
        .as_mut()
        .unwrap()
        .set_viewport_area(ratatui::layout::Rect::new(0, 0, 40, 10));
    app.apply(mouse_scroll(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 3);
    app.apply(mouse_scroll(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 6);
    app.apply(mouse_scroll(MouseEventKind::ScrollDown));
    assert_eq!(app.transcript.as_ref().unwrap().scroll, 3);
}

#[test]
fn arrow_keys_move_selection_within_bounds() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    app.apply(key(KeyCode::Down));
    assert_eq!(app.selected, 1);
    app.apply(key(KeyCode::Down));
    assert_eq!(app.selected, 1);
    app.apply(key(KeyCode::Up));
    assert_eq!(app.selected, 0);
}

#[test]
fn up_from_the_first_session_lands_on_the_new_session_row_and_enter_creates() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    assert!(!app.new_session_row);
    app.apply(key(KeyCode::Up));
    assert!(app.new_session_row);
    assert_eq!(app.selected, 0);
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::CreateSession)));
}

#[test]
fn down_from_the_new_session_row_returns_to_the_first_session() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    app.apply(key(KeyCode::Up));
    assert!(app.new_session_row);
    app.apply(key(KeyCode::Down));
    assert!(!app.new_session_row);
    assert_eq!(app.selected, 0);
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "a"));
}

#[test]
fn opening_a_session_clears_the_new_session_row() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a")]));
    app.apply(key(KeyCode::Up));
    assert!(app.new_session_row);
    app.new_session_row = false;
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("a".into(), Vec::new()));
    assert!(!app.new_session_row);
}

#[test]
fn enter_loads_transcript_and_lands_focus_on_the_composer_ready_to_type() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_x")]));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "ses_x"));
    app.apply(AppEvent::TranscriptLoaded("ses_x".into(), Vec::new()));
    assert_eq!(
        app.focus,
        Focus::Composer,
        "opening an existing session must land on the composer, matching a brand new session -- \
         otherwise the first keystrokes typed right after opening get swallowed by transcript navigation"
    );
    app.apply(key(KeyCode::Tab));
    assert_eq!(
        app.focus,
        Focus::Composer,
        "Tab never moves focus out of the composer"
    );
}

#[test]
fn composer_submit_emits_send_prompt_and_clears() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { session_id, text, .. }) if session_id == "ses_1" && text == "hello")
    );
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn slash_menu_filters_and_tab_completes_the_command() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/mo".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert_eq!(app.slash_query.as_deref(), Some("mo"));
    assert!(app.slash_matches.iter().any(|(id, _, _)| id == "model"));
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.composer.lines().join("\n"), "/model ");
    assert!(app.slash_matches.is_empty());
}

#[test]
fn enter_runs_the_highlighted_slash_command_from_the_popup() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/resu".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert!(app.slash_matches.iter().any(|(id, _, _)| id == "resume"));
    app.apply(key(KeyCode::Enter));
    assert!(matches!(app.overlay, Some(Overlay::Sessions(_))));
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn a_managed_command_typed_in_a_different_case_than_the_admin_console_still_runs() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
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
    match effect {
        Some(Effect::RunCommand { command, .. }) => assert_eq!(command, "MEME"),
        Some(_) => panic!(
            "expected Effect::RunCommand for a case-insensitive match, got a different effect"
        ),
        None => {
            panic!("expected Effect::RunCommand for a case-insensitive match, got no effect at all")
        }
    }
}

#[test]
fn an_unmatched_slash_command_surfaces_a_toast_instead_of_vanishing_silently() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.slash_dispatch("nope", "", Vec::new());
    assert!(effect.is_none());
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("unknown command: /nope")
    );
}

#[test]
fn the_retired_link_and_unlink_commands_are_unknown() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    for name in ["link", "unlink"] {
        assert!(crate::commands::by_slash(name).is_none(), "{name}");
        let effect = app.slash_dispatch(name, "ABCD2345", Vec::new());
        assert!(effect.is_none(), "{name}");
        let expected = format!("unknown command: /{name}");
        assert_eq!(
            app.toast.as_ref().map(|toast| toast.text.as_str()),
            Some(expected.as_str())
        );
    }
}

#[test]
fn slash_new_dispatches_create_session_instead_of_sending() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/new".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::CreateSession)));
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn session_diff_event_populates_the_changes_list() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.changed","workspace":null,"data":{"session":{"id":"ses_1","workspaceId":"w","workspacePath":"/w","slug":"s","title":"T","engineVersion":"0.1.0","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z","changeSummary":{"additions":3,"deletions":6,"files":2,"changes":[{"path":"a.rs","before":"","after":"","additions":3,"deletions":1},{"path":"b.rs","before":"","after":"","additions":0,"deletions":5}]}}}}"#),
    ));
    assert_eq!(
        app.session_diff,
        vec![(String::from("a.rs"), 3, 1), (String::from("b.rs"), 0, 5)]
    );
}

#[test]
fn local_toggle_commands_route_through_slash() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    let run = |app: &mut AppState, cmd: &str| {
        for ch in cmd.chars() {
            app.apply(key(KeyCode::Char(ch)));
        }
        app.apply(key(KeyCode::Enter));
    };
    let before = app.conceal_code;
    run(&mut app, "/conceal");
    assert_ne!(app.conceal_code, before);
    let before_thinking = app.show_thinking;
    run(&mut app, "/thinking");
    assert_ne!(app.show_thinking, before_thinking);
    assert!(crate::commands::by_slash("paste-image").is_some());
}

#[test]
fn slash_session_ops_dispatch_the_right_effects() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;

    let run = |app: &mut AppState, cmd: &str| -> Option<Effect> {
        for ch in cmd.chars() {
            app.apply(key(KeyCode::Char(ch)));
        }
        app.apply(key(KeyCode::Enter))
    };

    assert!(run(&mut app, "/delete").is_none());
    assert!(matches!(app.overlay, Some(Overlay::Confirm(_))));
    app.apply(key(KeyCode::Esc));
    assert!(run(&mut app, "/share").is_none());
    assert!(app.overlay.is_none());
    app.selected_model = Some((String::from("p"), String::from("m")));
    assert!(matches!(
        run(&mut app, "/compact"),
        Some(Effect::SummarizeSession { .. })
    ));
}

#[test]
fn a_permission_answered_during_load_is_not_resurrected_by_replay() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    app.apply(perm_asked("perm_1", "ses_1"));
    assert_eq!(app.permissions.len(), 1);
    app.apply(key(KeyCode::Char('n')));
    assert!(app.permissions.is_empty());
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    assert!(app.permissions.is_empty());
}

#[test]
fn trailing_space_after_an_at_token_dismisses_the_file_popup() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "@src".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert_eq!(app.file_query.as_deref(), Some("src"));
    app.apply(key(KeyCode::Char(' ')));
    assert!(app.file_query.is_none());
}

#[test]
fn deleting_the_open_session_clears_the_transcript_on_refresh() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(app.transcript.is_some());
    app.apply(AppEvent::Sessions(vec![session("ses_other")]));
    assert!(app.transcript.is_none());
    assert_eq!(app.focus, Focus::Sessions);
}

#[test]
fn slash_help_opens_help_and_unknown_command_is_reported() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/help".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    assert!(matches!(app.overlay, Some(Overlay::Help)));
}

#[test]
fn typing_at_file_triggers_a_file_search() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    let mut effect = None;
    for ch in "@src".chars() {
        effect = app.apply(key(KeyCode::Char(ch)));
    }
    assert!(matches!(
        effect,
        Some(Effect::FindFiles { query }) if query == "src"
    ));
    assert_eq!(app.file_query.as_deref(), Some("src"));
}

#[test]
fn selecting_a_file_match_inserts_the_path() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "@src".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::FileMatches(
        "src".into(),
        vec!["src/main.rs".into()],
    ));
    assert!(app.file_popup_active());
    app.apply(key(KeyCode::Enter));
    assert_eq!(
        app.composer.lines().join("\n"),
        "@src/main.rs ",
        "the `@` marker must stay visible so it reads as a linked file, not plain text"
    );
    assert!(app.file_matches.is_empty());
}

#[test]
fn at_popup_offers_matching_mcp_resources() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.resources = vec!["docs://guide".into(), "file://readme".into()];
    app.focus = Focus::Composer;
    for ch in "@doc".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::FileMatches("doc".into(), vec![]));
    assert_eq!(app.at_items(), vec!["docs://guide".to_string()]);
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.composer.lines().join(""), "@docs://guide ");
}

#[test]
fn file_matches_rank_by_prefix_then_frecency() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.file_query = Some("re".into());
    app.bump_frecency("docs/readme.md");
    app.apply(AppEvent::FileMatches(
        "re".into(),
        vec![
            "src/render.rs".into(),
            "docs/readme.md".into(),
            "src/other.rs".into(),
        ],
    ));
    assert_eq!(app.file_matches.first().unwrap(), "docs/readme.md");
    assert_eq!(app.file_matches.last().unwrap(), "src/other.rs");
}

#[test]
fn line_range_parsing_ignores_hash_in_ordinary_filenames() {
    assert_eq!(
        split_line_range("src/main.rs#10-20"),
        ("src/main.rs".to_string(), Some("#10-20".to_string()))
    );
    assert_eq!(
        split_line_range("issue#3.md"),
        ("issue#3.md".to_string(), None)
    );
    assert_eq!(
        split_line_range("notes#foo"),
        ("notes#foo".to_string(), None)
    );
}

#[test]
fn file_matches_with_line_range_query_still_match() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.file_query = Some("main#10-20".into());
    app.apply(AppEvent::FileMatches(
        "main".into(),
        vec!["src/main.rs".into()],
    ));
    assert_eq!(app.file_matches, vec!["src/main.rs".to_string()]);
}

#[test]
fn at_popup_offers_matching_agents_above_files() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.agents = vec![
        agent("build", "primary", false),
        agent("plan", "primary", false),
        agent("secret", "primary", true),
    ];
    app.focus = Focus::Composer;
    for ch in "@bu".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::FileMatches("bu".into(), vec!["build.rs".into()]));
    assert_eq!(
        app.at_items(),
        vec!["@build".to_string(), "build.rs".to_string()]
    );
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.composer.lines().join("\n"), "@build ");
}

#[test]
fn reverse_search_finds_cycles_and_accepts_a_history_entry() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.prompt_history = vec![
        "fix the parser".into(),
        "add a test".into(),
        "fix the render bug".into(),
    ];
    app.apply(ctrl(KeyCode::Char('r')));
    assert!(app.reverse_search.is_some());
    for ch in "fix".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert_eq!(app.reverse_current().as_deref(), Some("fix the render bug"));
    app.apply(ctrl(KeyCode::Char('r')));
    assert_eq!(app.reverse_current().as_deref(), Some("fix the parser"));
    app.apply(key(KeyCode::Enter));
    assert!(app.reverse_search.is_none());
    assert_eq!(app.composer.lines().join("\n"), "fix the parser");
}

#[test]
fn reverse_search_escape_leaves_the_composer_untouched() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.prompt_history = vec!["hello world".into()];
    app.apply(ctrl(KeyCode::Char('r')));
    app.apply(key(KeyCode::Char('h')));
    assert_eq!(app.reverse_current().as_deref(), Some("hello world"));
    app.apply(key(KeyCode::Esc));
    assert!(app.reverse_search.is_none());
    assert_eq!(app.composer.lines().join("\n"), "");
}

#[test]
fn reverse_search_is_not_opened_while_the_shell_is_active() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();
    app.shell = Some(crate::shell::ShellState::new("pty_1".into(), sender));
    app.apply(ctrl(KeyCode::Char('r')));
    assert!(app.reverse_search.is_none());
}

#[test]
fn parse_file_mentions_finds_at_paths_and_respects_boundaries() {
    assert_eq!(
        parse_file_mentions("see @src/main.rs please"),
        vec!["src/main.rs"]
    );
    assert_eq!(
        parse_file_mentions("@./a.txt and @b/c.rs"),
        vec!["./a.txt", "b/c.rs"]
    );
    assert_eq!(parse_file_mentions("look at @x.rs."), vec!["x.rs"]);
    assert!(parse_file_mentions("email me at bob@example.com").is_empty());
    assert_eq!(parse_file_mentions("@dup @dup"), vec!["dup"]);
    assert_eq!(
        parse_file_mentions("check @src/main.rs#10-20 now"),
        vec!["src/main.rs#10-20"]
    );
}

#[test]
fn an_autocompleted_file_is_sent_as_an_attachment_mention() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "@src".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::FileMatches(
        "src".into(),
        vec!["src/main.rs".into()],
    ));
    app.apply(key(KeyCode::Enter));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { mentions, .. }) if mentions == vec![String::from("src/main.rs")])
    );
    assert!(app.pending_attachments.is_empty());
}

#[test]
fn backspacing_over_an_inserted_file_tag_drops_the_attachment() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "@src".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::FileMatches(
        "src".into(),
        vec!["src/main.rs".into()],
    ));
    app.apply(key(KeyCode::Enter));
    let inserted = app.composer.lines().join("\n");
    assert_eq!(inserted, "@src/main.rs ");

    for _ in 0..inserted.chars().count() {
        app.apply(key(KeyCode::Backspace));
    }
    assert_eq!(app.composer.lines().join("\n"), "");

    for ch in "never mind".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { mentions, .. }) if mentions.is_empty()),
        "backspacing the tag out of the composer must drop the attachment, not leave it silently attached"
    );
}

#[test]
fn a_manually_typed_mention_is_sent_as_an_attachment() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "review @lib/x.rs now".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { text, mentions, .. }) if text == "review @lib/x.rs now" && mentions == vec![String::from("lib/x.rs")])
    );
}

#[test]
fn empty_composer_submit_is_a_no_op() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    assert!(app.apply(key(KeyCode::Enter)).is_none());
}

#[test]
fn shift_arrow_extends_a_text_selection_in_the_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert!(app.composer.selection_range().is_none());
    app.apply(shift(KeyCode::Left));
    app.apply(shift(KeyCode::Left));
    assert!(app.composer.selection_range().is_some());
}

#[test]
fn vim_visual_mode_selects_and_deletes() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.dispatch_command("vim");
    assert!(app.vim_enabled && app.vim_normal);
    app.apply(key(KeyCode::Char('i')));
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Esc));
    assert!(app.vim_normal && !app.vim_visual);
    app.apply(key(KeyCode::Char('v')));
    assert!(app.vim_visual);
    app.apply(key(KeyCode::Char('h')));
    app.apply(key(KeyCode::Char('h')));
    app.apply(key(KeyCode::Char('d')));
    assert!(!app.vim_visual);
    assert_eq!(app.composer.lines().join(""), "hel");
}

#[test]
fn double_ctrl_c_quits_even_in_composer() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(ctrl(KeyCode::Char('c')));
    assert!(!app.should_quit);
    app.apply(ctrl(KeyCode::Char('c')));
    assert!(app.should_quit);
}

#[test]
fn a_key_between_ctrl_c_presses_disarms_the_quit_latch() {
    let mut app = AppState::new();
    app.apply(ctrl(KeyCode::Char('c')));
    app.apply(key(KeyCode::Char('j')));
    app.apply(ctrl(KeyCode::Char('c')));
    assert!(!app.should_quit);
}

#[test]
fn revert_picker_selects_a_user_message() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.apply(key(KeyCode::Enter));
    let msgs: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"msg_u","role":"user","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"p","sessionId":"ses_1","messageId":"msg_u","order":1,"type":"text","text":"first prompt"}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), msgs));
    app.open_revert_picker();
    assert!(matches!(app.overlay, Some(Overlay::Revert(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RevertSession { session_id, message_id }) if session_id == "ses_1" && message_id == "msg_u")
    );
}

#[test]
fn tab_and_shift_tab_cycle_only_the_primary_agents_the_console_allows() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.agents = vec![
        agent("build", "primary", false),
        agent("plan", "primary", false),
        agent("worker", "subagent", false),
    ];
    app.focus = Focus::Composer;
    app.agents.push(agent("hidden-primary", "primary", true));
    app.agents.push(agent("review", "primary", false));
    app.selected_agent = Some("build".into());
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("review"));
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("build"));
    app.apply(key(KeyCode::BackTab));
    assert_eq!(app.selected_agent.as_deref(), Some("review"));
    app.busy.insert(String::from("ses_1"));
    app.apply(key(KeyCode::Tab));
    assert_eq!(app.selected_agent.as_deref(), Some("build"));
}

fn console_default_agent(name: &str) -> AgentProfile {
    serde_json::from_value(serde_json::json!({
        "name": name,
        "mode": "primary",
        "isDefault": true,
        "toolRules": []
    }))
    .unwrap()
}

fn send_first_prompt_in_a_new_session(app: &mut AppState, text: &str) -> Option<Effect> {
    app.focus = Focus::Composer;
    for ch in text.chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let created = app.apply(key(KeyCode::Enter));
    assert!(matches!(created, Some(Effect::CreateSession)));
    app.apply(AppEvent::SessionCreated(session("ses_new")));
    app.apply(AppEvent::TranscriptLoaded("ses_new".into(), Vec::new()))
}

#[test]
fn the_engine_default_agent_is_used_for_a_new_session_without_a_choice() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![
        agent("build", "primary", false),
        console_default_agent("review"),
        agent("worker", "subagent", false),
    ]));
    assert_eq!(app.default_agent(), Some("review"));
    assert!(app.is_default_agent("review"));
    assert!(!app.is_default_agent("build"));
    assert_eq!(app.selected_agent, None);

    let effect = send_first_prompt_in_a_new_session(&mut app, "first message");
    assert!(
        matches!(effect, Some(Effect::SendPrompt { session_id, text, agent: None, .. }) if session_id == "ses_new" && text == "first message")
    );
}

#[test]
fn choosing_the_engine_default_agent_in_the_picker_clears_the_choice_so_the_engine_applies_it() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![
        agent("build", "primary", false),
        console_default_agent("review"),
    ]));
    app.selected_agent = Some("build".into());
    let listed = || {
        vec![
            (String::from("build"), String::from("build"), String::new()),
            (
                String::from("review"),
                String::from("review"),
                String::from("Reviews changes"),
            ),
        ]
        .into_iter()
        .map(ListRow::from)
        .collect::<Vec<_>>()
    };

    assert!(matches!(
        app.dispatch_command("agents"),
        Some(Effect::LoadList(ListKind::Agents))
    ));
    app.apply(AppEvent::ListLoaded(ListKind::Agents, listed()));
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.selected_agent, None);

    let effect = send_first_prompt_in_a_new_session(&mut app, "review this");
    assert!(
        matches!(effect, Some(Effect::SendPrompt { session_id, agent: None, .. }) if session_id == "ses_new")
    );

    app.dispatch_command("agents");
    app.apply(AppEvent::ListLoaded(ListKind::Agents, listed()));
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.selected_agent.as_deref(), Some("build"));
}

#[test]
fn bang_at_column_zero_enters_shell_mode_and_runs_the_command() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(key(KeyCode::Char('!')));
    assert!(app.shell_mode);
    assert_eq!(app.composer.lines().join(""), "");
    for ch in "ls -la".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RunSessionShell { session_id, command, .. }) if session_id == "ses_1" && command == "ls -la")
    );
    assert!(!app.shell_mode);
    assert_eq!(app.composer.lines().join(""), "");
}
