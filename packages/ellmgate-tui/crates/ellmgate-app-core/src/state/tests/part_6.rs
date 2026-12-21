use super::*;

#[test]
fn shell_mode_runs_lines_interrupts_and_shows_output() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.dispatch_command("shell");
    assert!(matches!(effect, Some(Effect::OpenShell)));

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    app.apply(AppEvent::ShellOpened("pty_1".into(), tx));
    assert!(app.shell.is_some());

    app.focus = Focus::Composer;
    for ch in "ls -la".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Enter));
    assert_eq!(rx.try_recv().unwrap(), "ls -la\n");
    assert_eq!(app.composer.lines().join(""), "");

    app.apply(ctrl(KeyCode::Char('c')));
    assert_eq!(rx.try_recv().unwrap(), "\u{3}");
    assert!(!app.should_quit);

    app.apply(AppEvent::ShellOutput("\x1b[32mhello\x1b[0m\r\n".into()));
    assert!(app.shell.as_ref().unwrap().output.contains("hello"));

    let effect = app.apply(key(KeyCode::Esc));
    assert!(matches!(effect, Some(Effect::CloseShell { pty_id }) if pty_id == "pty_1"));
    assert!(app.shell.is_none());
}

#[test]
fn opening_a_session_restores_its_last_model_and_agent() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"anthropic","modelId":"claude-x","mode":"","agent":"plan","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-x")))
    );
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
}

#[test]
fn up_down_recall_prompt_history_at_buffer_ends() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for prompt in ["first", "second"] {
        for ch in prompt.chars() {
            app.apply(key(KeyCode::Char(ch)));
        }
        app.apply(key(KeyCode::Enter));
        app.apply(status_event("ses_1", "idle"));
    }
    assert_eq!(app.composer.lines().join(""), "");
    app.apply(key(KeyCode::Up));
    assert_eq!(app.composer.lines().join(""), "second");
    app.apply(key(KeyCode::Up));
    assert_eq!(app.composer.lines().join(""), "first");
    app.apply(key(KeyCode::Down));
    assert_eq!(app.composer.lines().join(""), "second");
}

#[test]
fn timeline_picker_jumps_the_transcript_to_a_message() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"mu","role":"user","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"pu","sessionId":"ses_1","messageId":"mu","order":1,"type":"text","text":"jump target"}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    app.dispatch_command("timeline");
    assert!(matches!(app.overlay, Some(Overlay::Timeline(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert_eq!(app.focus, Focus::Transcript);
    assert!(app.overlay.is_none());
}

#[test]
fn a_server_command_surfaces_in_the_slash_menu_and_runs() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let commands: Vec<SlashCommand> = serde_json::from_str(
        r#"[{"name":"review","description":"review changes","source":"command","template":"","hints":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::Commands(commands));
    app.focus = Focus::Composer;
    for ch in "/rev".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert!(app.slash_matches.iter().any(|(id, _, _)| id == "review"));
    for ch in "iew pr".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RunCommand { command, arguments, .. }) if command == "review" && arguments == "pr")
    );
}

fn typed_slash_menu(hints: &str) -> AppState {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let commands: Vec<SlashCommand> = serde_json::from_str(&format!(
        r#"[{{"name":"review","description":"review changes","source":"command","template":"Review $ARGUMENTS","hints":{hints}}}]"#
    ))
    .unwrap();
    app.apply(AppEvent::Commands(commands));
    app.focus = Focus::Composer;
    for ch in "/revi".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app
}

#[test]
fn picking_a_command_that_takes_arguments_stages_it_for_typing() {
    let mut app = typed_slash_menu(r#"["$ARGUMENTS"]"#);
    assert!(
        app.slash_matches
            .iter()
            .any(|(id, display, _)| id == "review" && display == "review <text>")
    );
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert_eq!(app.composer.lines().join(""), "/review ");
    assert!(app.slash_matches.is_empty());
    for ch in "src/auth.rs".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RunCommand { command, arguments, .. }) if command == "review" && arguments == "src/auth.rs")
    );
}

#[test]
fn picking_a_command_without_arguments_runs_it_at_once() {
    let mut app = typed_slash_menu("[]");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::RunCommand { command, arguments, .. }) if command == "review" && arguments.is_empty())
    );
}

#[test]
fn refreshed_plugin_catalog_updates_an_open_slash_menu_without_restart() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Commands(vec![SlashCommand {
        name: "issue_tracker_create".to_string(),
        description: Some("Create an issue".to_string()),
        agent: None,
        model: None,
        source: Some(SlashCommandSource::Plugin),
        template: String::new(),
        runs_as_delegation: None,
        hints: Vec::new(),
    }]));
    app.focus = Focus::Composer;
    for ch in "/issue_".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert!(
        app.slash_matches
            .iter()
            .any(|(id, display, _)| id == "issue_tracker_create"
                && display == "issue_tracker_create:plugin")
    );

    app.apply(AppEvent::Commands(Vec::new()));
    assert!(app.slash_matches.is_empty());
}

#[test]
fn a_list_dialog_opens_from_fetched_items_and_dispatches() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(matches!(
        app.dispatch_command("memory"),
        Some(Effect::LoadList(ListKind::Memory))
    ));
    app.apply(AppEvent::ListLoaded(
        ListKind::Memory,
        vec![
            (
                String::from("mem_1"),
                String::from("likes rust"),
                String::from("global"),
            )
                .into(),
        ],
    ));
    assert!(matches!(
        app.overlay,
        Some(Overlay::List {
            kind: ListKind::Memory,
            ..
        })
    ));
}

#[test]
fn branch_tree_renders_the_session_hierarchy() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![
        session("parent"),
        child_session("kid_a", "parent"),
    ]));
    app.dispatch_command("branches");
    match &app.overlay {
        Some(Overlay::Info { title, lines }) => {
            assert_eq!(title, "branch tree");
            assert!(lines.iter().any(|l| l.contains("● T")));
            assert!(lines.iter().any(|l| l.contains("└─ child kid_a")));
        }
        _ => panic!("expected the branch tree"),
    }
}

#[test]
fn context_preview_summarises_the_open_session() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("context");
    match &app.overlay {
        Some(Overlay::Info { title, lines }) => {
            assert_eq!(title, "session context");
            assert!(lines.iter().any(|l| l.contains("messages")));
        }
        _ => panic!("expected the context preview"),
    }
}

#[test]
fn kill_agents_lists_running_children_and_aborts() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    app.apply(status_event("kid_a", "busy"));
    app.dispatch_command("kill");
    match &app.overlay {
        Some(Overlay::List {
            kind: ListKind::KillAgents,
            picker,
        }) => assert_eq!(picker.selected_id().as_deref(), Some("kid_a")),
        _ => panic!("expected the kill picker"),
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::AbortSession { session_id }) if session_id == "kid_a"));
}

#[test]
fn draft_saves_the_prompt_and_the_drafts_list_restores_it() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "draft one".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.dispatch_command("draft");
    assert_eq!(app.composer.lines().join(""), "");
    assert_eq!(app.saved_drafts, vec![String::from("draft one")]);
    assert!(app.drafts_dirty);
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("Draft saved (1 saved)")
    );
    app.dispatch_command("drafts");
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.composer.lines().join(""), "draft one");
    assert!(app.saved_drafts.is_empty());
}

#[test]
fn typed_draft_command_saves_its_argument() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "/draft remember this".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.slash_query = None;
    app.slash_matches.clear();
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.saved_drafts, vec![String::from("remember this")]);
}

#[test]
fn empty_drafts_say_so() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("drafts");
    assert!(app.overlay.is_none());
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("No saved drafts")
    );
}

#[test]
fn restoring_a_draft_into_a_non_empty_prompt_saves_the_prompt_first() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.saved_drafts = vec![String::from("saved earlier")];
    for ch in "work in progress".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.dispatch_command("drafts");
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.composer.lines().join(""), "saved earlier");
    assert_eq!(app.saved_drafts, vec![String::from("work in progress")]);
}

#[test]
fn drafts_list_restores_a_selected_draft_and_ctrl_d_deletes() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.saved_drafts = vec!["older".into(), "newer".into()];
    app.dispatch_command("drafts");
    match app.overlay.as_ref() {
        Some(Overlay::List {
            kind: ListKind::Drafts,
            picker,
        }) => {
            assert_eq!(picker.selected_id().as_deref(), Some("1"));
            assert_eq!(picker.title, DRAFTS_TITLE);
        }
        _ => panic!("expected the drafts list"),
    }
    app.apply(ctrl(KeyCode::Char('d')));
    assert_eq!(app.saved_drafts, vec!["older".to_string()]);
    app.apply(key(KeyCode::Enter));
    assert_eq!(app.composer.lines().join(""), "older");
}

#[test]
fn retired_stash_commands_are_unknown() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    for name in ["stash", "stash-pop", "unstash", "stashes", "stash-list"] {
        assert!(app.slash_dispatch(name, "", Vec::new()).is_none());
        let expected = format!("unknown command: /{name}");
        assert_eq!(
            app.toast.as_ref().map(|toast| toast.text.as_str()),
            Some(expected.as_str())
        );
    }
}

#[test]
fn background_returns_to_the_session_list() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("background");
    assert!(app.transcript.is_none());
    assert_eq!(app.focus, Focus::Sessions);
}

#[test]
fn a_late_list_response_does_not_clobber_another_overlay() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.overlay = Some(Overlay::Help);
    app.apply(AppEvent::ListLoaded(
        ListKind::Memory,
        vec![(String::from("x"), String::from("x"), String::new()).into()],
    ));
    assert!(matches!(app.overlay, Some(Overlay::Help)));
}

#[test]
fn memory_list_ctrl_d_confirms_forget() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("memory");
    app.apply(AppEvent::ListLoaded(
        ListKind::Memory,
        vec![
            (
                String::from("mem_1"),
                String::from("likes rust"),
                String::from("preferences"),
            )
                .into(),
        ],
    ));
    app.apply(ctrl(KeyCode::Char('d')));
    assert!(matches!(app.overlay, Some(Overlay::Confirm(_))));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(effect, Some(Effect::MemoryForget { id }) if id == "mem_1"));
}

#[test]
fn slash_command_toggles_the_shell() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.dispatch_command("shell");
    assert!(matches!(effect, Some(Effect::OpenShell)));
}

#[test]
fn a_toast_expires_after_its_ticks_elapse() {
    let mut app = AppState::new();
    app.toast("hello");
    assert!(app.toast.is_some());
    for _ in 0..TOAST_TICKS {
        app.apply(AppEvent::Tick);
    }
    assert!(app.toast.is_none());
}

#[test]
fn spawn_mode_provisions_config_after_sign_in() {
    let mut app = AppState::new();
    app.attach_mode = false;
    app.auth_config = Some(community_config());
    let effect = app.apply(AppEvent::AuthSucceeded(Box::new(user_tokens())));
    assert_eq!(app.config_state, ConfigState::Provisioning);
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
    assert!(app.config_state.blocks_ui());
}

#[test]
fn provisioning_is_core_even_in_attach_mode() {
    let mut app = AppState::new();
    app.attach_mode = true;
    app.auth_config = Some(community_config());
    let effect = app.apply(AppEvent::AuthSucceeded(Box::new(user_tokens())));
    assert_eq!(app.config_state, ConfigState::Provisioning);
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
}

#[test]
fn provision_ok_unblocks_the_ui() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Provisioning;
    app.apply(AppEvent::ConfigProvisioned(ProvisionOutcome::Ok {
        models: 4,
        providers: 2,
    }));
    assert_eq!(app.config_state, ConfigState::Ready);
    assert!(!app.config_state.blocks_ui());
}

#[test]
fn successful_provision_reloads_the_catalog() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Provisioning;
    let effect = app.apply(AppEvent::ConfigProvisioned(ProvisionOutcome::Ok {
        models: 2,
        providers: 1,
    }));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
}

#[test]
fn recovering_from_a_gate_reloads_the_catalog() {
    let mut app = AppState::new();
    app.config_state = ConfigState::NoModels {
        message: "no models".into(),
    };
    let effect = app.apply(AppEvent::ConfigRefreshed(ProvisionOutcome::Ok {
        models: 1,
        providers: 1,
    }));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert_eq!(app.config_state, ConfigState::Ready);
}

#[test]
fn steady_state_refresh_still_reloads_the_catalog() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Ready;
    let effect = app.apply(AppEvent::ConfigRefreshed(ProvisionOutcome::Ok {
        models: 1,
        providers: 1,
    }));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
}

#[test]
fn usage_blocked_shows_a_toast_and_keeps_the_footer_state_until_unblocked() {
    let mut app = AppState::new();
    let block = crate::usage_block::UsageBlock {
        reason: Some(String::from("Daily token limit reached.")),
        until: Some(String::from("2026-08-30 00:00 UTC")),
    };
    assert!(app.apply(AppEvent::UsageBlocked(block.clone())).is_none());
    assert_eq!(app.usage_block.as_ref(), Some(&block));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("Daily token limit reached. Resets 2026-08-30 00:00 UTC.")
    );
    assert_eq!(app.unread_notifications(), 1);
    app.apply(AppEvent::UsageUnblocked);
    assert!(app.usage_block.is_none());
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("Usage limit lifted. You can continue.")
    );
}

#[test]
fn a_replayed_identical_block_does_not_notify_again() {
    let mut app = AppState::new();
    let block = crate::usage_block::UsageBlock {
        reason: Some(String::from("Revoked")),
        until: None,
    };
    app.apply(AppEvent::UsageBlocked(block.clone()));
    app.apply(AppEvent::UsageBlocked(block));
    assert_eq!(app.unread_notifications(), 1);
}

#[test]
fn account_suspended_session_error_toasts_and_notifies() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.turn.failed","workspace":null,"data":{"error":{"code":"account_suspended","message":"Your account has been suspended by your organisation."},"sessionId":"ses_1"}}"#),
    ));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("Your account has been suspended by your organisation.")
    );
    assert_eq!(app.unread_notifications(), 1);
}

#[test]
fn a_cached_steady_state_refresh_does_not_reload_the_catalog() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Ready;
    let effect = app.apply(AppEvent::ConfigRefreshed(ProvisionOutcome::Cached));
    assert!(effect.is_none());
}

#[test]
fn catalog_invalidated_reloads_the_catalog_immediately() {
    let mut app = AppState::new();
    let effect = app.apply(AppEvent::CatalogInvalidated);
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
}

#[test]
fn not_activated_blocks_and_swallows_normal_input() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Provisioning;
    app.apply(AppEvent::ConfigProvisioned(
        ProvisionOutcome::LicenseBlocked {
            message: "activate a licence".into(),
        },
    ));
    assert!(app.config_state.blocks_ui());
    let effect = app.apply(key(KeyCode::Char('x')));
    assert!(effect.is_none());
    assert!(app.transcript.is_none());
}

#[test]
fn config_gate_retry_reprovisions() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Failed {
        reason: "unreachable".into(),
        message: "could not reach the admin console".into(),
    };
    let effect = app.apply(key(KeyCode::Char('r')));
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
    assert_eq!(app.config_state, ConfigState::Provisioning);
}

#[test]
fn config_gate_quit_exits() {
    let mut app = AppState::new();
    app.config_state = ConfigState::NoModels {
        message: "no models".into(),
    };
    app.apply(key(KeyCode::Char('q')));
    assert!(app.should_quit);
}

#[test]
fn config_refresh_tick_reprovisions_when_eligible() {
    let mut app = AppState::new();
    app.attach_mode = false;
    app.auth_config = Some(community_config());
    app.auth_state = AuthState::Authenticated;
    app.config_state = ConfigState::Ready;
    let effect = app.apply(AppEvent::ConfigRefreshTick);
    assert!(matches!(effect, Some(Effect::RefreshConfig)));
}

#[test]
fn config_refresh_tick_is_silent_in_attach_mode() {
    let mut app = AppState::new();
    app.attach_mode = true;
    app.auth_config = Some(community_config());
    app.auth_state = AuthState::Authenticated;
    assert!(app.apply(AppEvent::ConfigRefreshTick).is_none());
}

#[test]
fn config_refresh_tick_skips_while_provisioning() {
    let mut app = AppState::new();
    app.attach_mode = false;
    app.auth_config = Some(community_config());
    app.auth_state = AuthState::Authenticated;
    app.config_state = ConfigState::Provisioning;
    assert!(app.apply(AppEvent::ConfigRefreshTick).is_none());
}

#[test]
fn refresh_enforces_new_restrictions_mid_session() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Ready;
    app.apply(AppEvent::ConfigRefreshed(
        ProvisionOutcome::LicenseBlocked {
            message: "licence revoked".into(),
        },
    ));
    assert!(app.config_state.blocks_ui());
    assert!(matches!(
        app.config_state,
        ConfigState::LicenseBlocked { .. }
    ));
}

#[test]
fn refresh_recovers_the_ui_when_config_becomes_valid() {
    let mut app = AppState::new();
    app.config_state = ConfigState::NoModels {
        message: "no models".into(),
    };
    app.apply(AppEvent::ConfigRefreshed(ProvisionOutcome::Ok {
        models: 3,
        providers: 1,
    }));
    assert_eq!(app.config_state, ConfigState::Ready);
    assert!(!app.config_state.blocks_ui());
}

#[test]
fn unauthorized_provisioning_triggers_reauth_not_a_config_error() {
    let mut app = AppState::new();
    app.auth_config = Some(community_config());
    app.config_state = ConfigState::Provisioning;
    app.apply(AppEvent::ConfigProvisioned(ProvisionOutcome::Failed {
        reason: "session_expired".into(),
        message: "401".into(),
    }));
    assert_eq!(app.config_state, ConfigState::Ready);
    assert!(matches!(app.auth_state, AuthState::ReauthInProgress { .. }));
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
}

#[test]
fn logout_clears_the_session_and_returns_to_the_login_gate() {
    let mut app = AppState::new();
    app.auth_config = Some(community_config());
    app.auth_state = AuthState::Authenticated;
    let effect = app.dispatch_command("logout");
    assert!(matches!(effect, Some(Effect::SignOutUser)));
    assert!(app.auth_state.blocks_ui());
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
    assert!(app.transcript.is_none());
}

#[test]
fn logout_is_a_noop_when_not_signed_in() {
    let mut app = AppState::new();
    app.auth_config = None;
    assert!(app.dispatch_command("logout").is_none());
}

#[test]
fn cached_config_unblocks_the_ui_offline() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Provisioning;
    app.apply(AppEvent::ConfigProvisioned(ProvisionOutcome::Cached));
    assert_eq!(app.config_state, ConfigState::Ready);
    assert!(!app.config_state.blocks_ui());
}

#[test]
fn transient_refresh_failure_does_not_block() {
    let mut app = AppState::new();
    app.config_state = ConfigState::Ready;
    app.apply(AppEvent::ConfigRefreshed(ProvisionOutcome::Failed {
        reason: "unreachable".into(),
        message: "network blip".into(),
    }));
    assert_eq!(app.config_state, ConfigState::Ready);
    assert!(!app.config_state.blocks_ui());
}

#[test]
fn enterprise_overlay_retry_restarts_login() {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthError {
        message: "boom".into(),
    };
    app.apply(AppEvent::AuthFailed("boom".into()));
    let effect = app.on_input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        KeyCode::Char('r'),
        KeyModifiers::empty(),
    )));
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
}

#[test]
fn enterprise_retry_ignored_while_login_in_flight() {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthInProgress;
    app.overlay = Some(Overlay::Login(LoginState::browser()));
    let effect = app.on_input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        KeyCode::Char('r'),
        KeyModifiers::empty(),
    )));
    assert!(effect.is_none());
}

#[test]
fn the_skills_list_shows_the_engines_managed_skills_and_inserts_the_chosen_one() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(matches!(
        app.dispatch_command("skills"),
        Some(Effect::LoadList(ListKind::Skills))
    ));
    app.apply(AppEvent::ListLoaded(
        ListKind::Skills,
        vec![
            (
                String::from("conformance-managed-skill"),
                String::from("conformance-managed-skill"),
                String::from("Follow the conformance checklist"),
            )
                .into(),
        ],
    ));
    assert!(matches!(
        app.overlay,
        Some(Overlay::List {
            kind: ListKind::Skills,
            ..
        })
    ));
    assert!(
        app.list_choose(ListKind::Skills, String::from("conformance-managed-skill"))
            .is_none()
    );
    assert_eq!(app.composer.lines().join(""), "/conformance-managed-skill ");
}
