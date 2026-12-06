use super::*;

#[test]
fn selecting_a_model_records_it_as_recent_and_saves_prefs() {
    let mut app = AppState::new();
    two_model_providers(&mut app);
    app.open_model_picker();
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::SavePrefs { .. })));
    assert!(!app.prefs.recent_models.is_empty());

    app.open_model_picker();
    let Some(Overlay::Models(picker)) = &app.overlay else {
        panic!("expected model picker");
    };
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.label == "Recent" && !item.selectable)
    );
}

#[test]
fn ctrl_f_toggles_a_favourite_and_marks_it_with_a_star() {
    let mut app = AppState::new();
    two_model_providers(&mut app);
    app.open_model_picker();
    let effect = app.apply(ctrl(KeyCode::Char('f')));
    assert!(matches!(effect, Some(Effect::SavePrefs { .. })));
    assert_eq!(app.prefs.favorite_models.len(), 1);
    let Some(Overlay::Models(picker)) = &app.overlay else {
        panic!("expected model picker");
    };
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.label == "Favourites" && !item.selectable)
    );
    assert!(picker.items.iter().any(|item| item.detail.contains('★')));
}

#[test]
fn a_subagent_session_reports_a_breadcrumb() {
    let mut app = AppState::new();
    family(&mut app, "kid_b");
    let crumb = app.subagent_breadcrumb().unwrap();
    assert!(crumb.contains("subagent 2/2"));
    assert!(crumb.contains("parent") || crumb.contains('T'));
}

#[test]
fn a_top_level_session_has_no_breadcrumb() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(app.subagent_breadcrumb().is_none());
}

#[test]
fn a_retry_status_is_captured_and_cleared_on_idle() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.activity.changed","workspace":null,"data":{"activity":{"status":"retrying","sessionId":"ses_1","attempt":2,"message":"rate limited","nextAttemptAt":"1970-01-01T00:00:09.999Z"}}}"#),
    ));
    let status = app.retry_status().unwrap();
    assert_eq!(status.attempt, 2);
    assert_eq!(status.message, "rate limited");
    app.apply(status_event("ses_1", "idle"));
    assert!(app.retry_status().is_none());
}

#[test]
fn a_session_with_a_compacting_timestamp_is_flagged() {
    let mut app = AppState::new();
    let compacting: AgentSession = serde_json::from_str(
        r#"{"id":"ses_1","workspaceId":"p","workspacePath":"/w","slug":"s","title":"T","engineVersion":"1","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z","compactingSince":"1970-01-01T00:00:00.003Z"}"#,
    )
    .unwrap();
    app.apply(AppEvent::Sessions(vec![compacting]));
    app.loading = Some("ses_1".into());
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    assert!(app.is_compacting());
    open(&mut app, "ses_1");
    assert!(!app.is_compacting());
}

#[test]
fn a_task_part_queues_a_child_call_fetch_and_stores_the_summary() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[{"id":"pt","sessionId":"ses_1","messageId":"ma","order":1,"type":"tool_call","callId":"c","toolName":"task","executor":"engine","progress":{"status":"succeeded","input":{"description":"work"},"output":"","title":"work","metadata":{"kind":"task","sessionId":"kid","model":{"providerId":"p","modelId":"m"}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    let effect = app.apply(AppEvent::Tick);
    assert!(
        matches!(&effect, Some(Effect::LoadChildCalls { session_id, children }) if session_id == "ses_1" && children == &vec![String::from("kid")])
    );
    app.apply(AppEvent::ChildCalls(
        "ses_1".into(),
        vec![(String::from("kid"), String::from("edit main.rs"))],
    ));
    let summary = app.transcript.as_ref().unwrap().child_summary("kid");
    assert_eq!(summary, Some("edit main.rs"));
}

#[test]
fn tasks_picker_lists_the_children_of_the_current_session() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    app.dispatch_command("tasks");
    match &app.overlay {
        Some(Overlay::Tasks(picker)) => {
            let ids: Vec<&str> = picker.items.iter().map(|i| i.id.as_str()).collect();
            assert_eq!(ids, vec!["kid_a", "kid_b"]);
        }
        _ => panic!("expected a subagents picker"),
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "kid_a"));
}

#[test]
fn tasks_picker_requests_stats_and_enriches_rows_on_arrival() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    let effect = app.dispatch_command("tasks");
    let epoch = match &effect {
        Some(Effect::LoadTaskStats {
            session_id,
            children,
            epoch,
        }) => {
            assert_eq!(session_id, "parent");
            assert_eq!(
                children,
                &vec![String::from("kid_a"), String::from("kid_b")]
            );
            *epoch
        }
        _ => panic!("expected LoadTaskStats"),
    };
    app.apply(AppEvent::TaskStats(
        "parent".into(),
        epoch,
        vec![
            TaskStat {
                id: "kid_a".into(),
                messages: 3,
                tokens: 1500,
                cost: 0.12,
            },
            TaskStat {
                id: "kid_b".into(),
                messages: 1,
                tokens: 200,
                cost: 0.0,
            },
        ],
    ));
    match &app.overlay {
        Some(Overlay::Tasks(picker)) => {
            let a = picker.items.iter().find(|i| i.id == "kid_a").unwrap();
            assert!(a.detail.contains("3 msg"));
            assert!(a.detail.contains("1.5k tok"));
            assert!(a.detail.contains("$0.1200"));
        }
        _ => panic!("expected the enriched subagents picker"),
    }
}

#[test]
fn a_child_session_spawned_over_sse_becomes_navigable() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("parent")]));
    app.loading = Some(String::from("parent"));
    app.apply(AppEvent::TranscriptLoaded("parent".into(), Vec::new()));
    assert!(app.dispatch_command("tasks").is_none());
    assert!(app.overlay.is_none());
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.opened","workspace":null,"data":{"session":{"id":"kid_x","workspaceId":"p","workspacePath":"/w","slug":"s","title":"child","engineVersion":"1","createdAt":"1970-01-01T00:00:00.001Z","updatedAt":"1970-01-01T00:00:00.002Z","parentId":"parent"}}}"#),
    ));
    let effect = app.dispatch_command("tasks");
    assert!(
        matches!(&effect, Some(Effect::LoadTaskStats { children, .. }) if children == &vec![String::from("kid_x")])
    );
}

#[test]
fn session_deleted_over_sse_drops_it_from_the_list() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("a"), session("b")]));
    assert_eq!(app.sessions.len(), 2);
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"session.removed","workspace":null,"data":{"session":{"id":"a","workspaceId":"w","workspacePath":"/w","slug":"s","title":"","engineVersion":"0.1.0","createdAt":"1970-01-01T00:00:00.000Z","updatedAt":"1970-01-01T00:00:00.000Z"}}}"#),
    ));
    assert_eq!(app.sessions.len(), 1);
    assert_eq!(app.sessions[0].id, "b");
}

#[test]
fn a_stale_task_stats_response_is_ignored() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    app.dispatch_command("tasks");
    app.apply(AppEvent::TaskStats(
        "parent".into(),
        0,
        vec![TaskStat {
            id: "kid_a".into(),
            messages: 9,
            tokens: 9,
            cost: 9.0,
        }],
    ));
    match &app.overlay {
        Some(Overlay::Tasks(picker)) => {
            assert!(picker.items.iter().all(|i| !i.detail.contains("9 msg")));
        }
        _ => panic!("expected the placeholder picker to survive"),
    }
}

#[test]
fn task_stats_arrival_keeps_an_in_progress_filter() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    let epoch = match app.dispatch_command("tasks") {
        Some(Effect::LoadTaskStats { epoch, .. }) => epoch,
        _ => panic!("expected LoadTaskStats"),
    };
    for ch in "kid_b".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(AppEvent::TaskStats(
        "parent".into(),
        epoch,
        vec![
            TaskStat {
                id: "kid_a".into(),
                messages: 1,
                tokens: 1,
                cost: 0.0,
            },
            TaskStat {
                id: "kid_b".into(),
                messages: 2,
                tokens: 2,
                cost: 0.0,
            },
        ],
    ));
    match &app.overlay {
        Some(Overlay::Tasks(picker)) => {
            assert_eq!(picker.query, "kid_b");
            assert_eq!(picker.selected_id().as_deref(), Some("kid_b"));
        }
        _ => panic!("expected the enriched picker"),
    }
}

#[test]
fn slash_command_opens_the_parent_session() {
    let mut app = AppState::new();
    family(&mut app, "kid_a");
    let effect = app.dispatch_command("parent");
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "parent"));
}

#[test]
fn slash_command_cycles_to_the_next_sibling() {
    let mut app = AppState::new();
    family(&mut app, "kid_a");
    let effect = app.dispatch_command("next-subagent");
    assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "kid_b"));
}

#[test]
fn parent_navigation_toasts_when_there_is_no_parent() {
    let mut app = AppState::new();
    family(&mut app, "parent");
    let effect = app.dispatch_command("parent");
    assert!(effect.is_none());
    assert!(app.toast.is_some());
}

#[test]
fn context_percent_uses_model_limit_and_last_message_tokens() {
    let mut app = AppState::new();
    let base = ellmgate_client::testing::model("az", "gpt");
    let model = ellmgate_engine_api::catalog::ModelInfo {
        limits: ellmgate_engine_api::catalog::ModelLimits {
            context_tokens: 1000,
            ..base.limits
        },
        ..base
    };
    let list = vec![ellmgate_client::testing::provider(
        "az",
        "Azure",
        vec![model],
    )];
    app.apply(AppEvent::Providers(list));
    app.selected_model = Some((String::from("az"), String::from("gpt")));
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"ma","role":"assistant","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":200,"outputTokens":50,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    assert_eq!(app.context_percent(), Some(25));
}

#[test]
fn fork_opens_a_message_picker_and_forks_at_the_chosen_message() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"mu","role":"user","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"pu","sessionId":"ses_1","messageId":"mu","order":1,"type":"text","text":"start here"}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    app.dispatch_command("fork");
    assert!(matches!(app.overlay, Some(Overlay::Fork(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::ForkSession { session_id, message_id }) if session_id == "ses_1" && message_id.as_deref() == Some("mu"))
    );
}

#[test]
fn slash_command_toggles_plan_and_build_mode() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(app.selected_agent.is_none());
    app.dispatch_command("plan");
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
    app.dispatch_command("plan");
    assert!(app.selected_agent.is_none());
}

#[test]
fn plan_mode_agent_is_sent_with_the_prompt() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.selected_agent = Some(String::from("plan"));
    app.focus = Focus::Composer;
    for ch in "think".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::SendPrompt { agent, .. }) if agent.as_deref() == Some("plan"))
    );
}

#[test]
fn a_plan_part_from_another_session_does_not_switch_mode() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"message.block.changed","workspace":null,"data":{"block":{"id":"p_x","sessionId":"other_session","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"plan_enter","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}}}"#),
    ));
    assert!(app.selected_agent.is_none());
}

#[test]
fn a_streaming_plan_part_only_switches_once_completed() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let running = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.block.changed","workspace":null,"data":{"block":{"id":"p1","sessionId":"ses_1","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"plan_enter","executor":"engine","progress":{"status":"running","input":{},"startedAt":"1970-01-01T00:00:00.000Z"}}}}"#,
    ));
    app.apply(running);
    assert!(app.selected_agent.is_none());
    let done = AppEvent::Server(crate::test_support::frame(
        r#"{"event":"message.block.changed","workspace":null,"data":{"block":{"id":"p1","sessionId":"ses_1","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"plan_enter","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}}}"#,
    ));
    app.apply(done);
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
}

#[test]
fn a_completed_spec_enter_switches_to_the_spec_agent_and_exit_returns_to_build() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"message.block.changed","workspace":null,"data":{"block":{"id":"sp1","sessionId":"ses_1","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"spec_enter","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}}}"#),
    ));
    assert_eq!(app.selected_agent.as_deref(), Some("spec"));
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"message.block.changed","workspace":null,"data":{"block":{"id":"sp2","sessionId":"ses_1","messageId":"m1","order":1,"type":"tool_call","callId":"c","toolName":"spec_exit","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}}}"#),
    ));
    assert!(app.selected_agent.is_none());
}

#[test]
fn undo_keeps_focus_on_the_composer_after_the_reload() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"mu","role":"user","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"pu","sessionId":"ses_1","messageId":"mu","order":1,"type":"text","text":"redo me"}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    app.dispatch_command("undo");
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.composer.lines().join("\n"), "redo me");
}

#[test]
fn plan_enter_and_exit_parts_auto_switch_the_mode() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let part_event = |tool: &str| {
        AppEvent::Server(engine_event(
            "message.block.changed",
            serde_json::json!({"block": {
                "id": format!("p_{tool}"), "sessionId": "ses_1", "messageId": "m1", "order": 1,
                "type": "tool_call", "callId": "c1", "toolName": tool,
                "executor": "engine",
                "progress": {"status": "succeeded", "input": {}, "output": "", "title": "", "startedAt": "1970-01-01T00:00:00.000Z", "endedAt": "1970-01-01T00:00:00.000Z"}
            }}),
        ))
    };
    app.apply(part_event("plan_enter"));
    assert_eq!(app.selected_agent.as_deref(), Some("plan"));
    app.apply(part_event("plan_exit"));
    assert!(app.selected_agent.is_none());
}

#[test]
fn submit_shows_the_no_model_screen_when_providers_loaded_but_no_models_exist() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let list = ellmgate_client::testing::catalog_named(&[]);
    app.apply(AppEvent::Providers(list));
    app.focus = Focus::Composer;
    app.apply(key(KeyCode::Esc));
    for ch in "hi".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    let effect = app.apply(key(KeyCode::Enter));
    assert!(effect.is_none());
    assert!(app.model_availability_view().is_some());
    assert_eq!(app.composer.lines().join(""), "hi");
}

#[test]
fn fork_on_launch_forks_the_most_recent_session() {
    let mut app = AppState::new();
    app.pending_fork = Some(None);
    let effect = app.apply(AppEvent::Sessions(vec![session("ses_1"), session("ses_2")]));
    assert!(
        matches!(effect, Some(Effect::ForkSession { session_id, message_id: None }) if session_id == "ses_1")
    );
    assert!(app.pending_fork.is_none());
}

#[test]
fn debug_command_opens_a_diagnostics_panel() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("debug");
    match &app.overlay {
        Some(Overlay::Info { title, lines }) => {
            assert_eq!(title, "debug");
            assert!(lines.iter().any(|line| line.contains("server")));
            assert!(lines.iter().any(|line| line.contains("connection")));
        }
        _ => panic!("expected the debug info overlay"),
    }
}

#[test]
fn sensitive_paths_are_flagged() {
    assert!(is_sensitive_path("config/.env"));
    assert!(is_sensitive_path("keys/id_rsa"));
    assert!(is_sensitive_path("./my-secret.txt"));
    assert!(is_sensitive_path("certs/server.pem"));
    assert!(!is_sensitive_path("src/main.rs"));
}

#[test]
fn app_toggles_flip_their_flags() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("animations");
    assert!(!app.animations_enabled);
    app.dispatch_command("diff-wrap");
    assert!(app.diff_wrap);
    app.dispatch_command("conceal");
    assert!(app.conceal_code);
    app.dispatch_command("accessibility");
    assert!(app.accessibility);
    app.dispatch_command("terminal-title");
    assert!(!app.terminal_title);
}

#[test]
fn status_config_toggles_and_persists_item_visibility() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("statusline");
    assert!(matches!(
        app.overlay,
        Some(Overlay::List {
            kind: ListKind::StatusConfig,
            ..
        })
    ));
    assert!(app.status_visible("model"));
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::SavePrefs { .. })));
    assert!(!app.status_visible("model"));
}

#[test]
fn a_paste_right_after_a_copy_is_suppressed() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.dispatch_command("copy-all");
    app.apply(AppEvent::Input(Event::Paste("junk".into())));
    assert_eq!(app.composer.lines().join(""), "");
    app.apply(AppEvent::Input(Event::Paste("hello".into())));
    assert_eq!(app.composer.lines().join(""), "hello");
}

#[test]
fn slash_command_kills_the_shell() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();
    app.shell = Some(crate::shell::ShellState::new("pty_1".into(), sender));
    let effect = app.dispatch_command("shell");
    assert!(matches!(effect, Some(Effect::CloseShell { pty_id }) if pty_id == "pty_1"));
    assert!(app.shell.is_none());
}

#[test]
fn vim_pending_clears_when_another_handler_eats_the_next_key() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.dispatch_command("vim");
    app.apply(key(KeyCode::Char('i')));
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Char('d')));
    app.apply(ctrl(KeyCode::Char('p')));
    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Char('d')));
    assert_eq!(app.composer.lines().join(""), "hello");
}

#[test]
fn vim_dd_deletes_the_whole_line_including_the_newline() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.dispatch_command("vim");
    app.apply(key(KeyCode::Char('i')));
    for ch in "foo".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(shift(KeyCode::Enter));
    for ch in "bar".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Char('g')));
    app.apply(key(KeyCode::Char('g')));
    app.apply(key(KeyCode::Char('d')));
    app.apply(key(KeyCode::Char('d')));
    assert_eq!(app.composer.lines().join("\n"), "bar");
}

#[test]
fn status_config_keeps_the_cursor_on_the_toggled_item() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("statusline");
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Enter));
    match &app.overlay {
        Some(Overlay::List {
            kind: ListKind::StatusConfig,
            picker,
        }) => assert_eq!(picker.selected_id().as_deref(), Some("model")),
        _ => panic!("expected the status config picker"),
    }
}

#[test]
fn vim_mode_switches_between_normal_and_insert() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.dispatch_command("vim");
    assert!(app.vim_enabled && app.vim_normal);
    app.apply(key(KeyCode::Char('i')));
    assert!(!app.vim_normal);
    for ch in "hello".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert_eq!(app.composer.lines().join(""), "hello");
    app.apply(key(KeyCode::Esc));
    assert!(app.vim_normal);
    app.apply(key(KeyCode::Char('0')));
    app.apply(key(KeyCode::Char('x')));
    assert_eq!(app.composer.lines().join(""), "ello");
    app.apply(key(KeyCode::Char('l')));
    assert_eq!(app.composer.lines().join(""), "ello");
}

#[test]
fn ctrl_z_requests_a_suspend_on_unix_only() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    app.apply(ctrl(KeyCode::Char('z')));
    assert_eq!(app.should_suspend, cfg!(unix));
}

#[test]
fn slash_command_requests_the_external_editor_and_output_replaces_the_draft() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.focus = Focus::Composer;
    for ch in "draft text".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.dispatch_command("editor");
    assert_eq!(app.editor_request.as_deref(), Some("draft text"));
    app.apply_editor_output("edited text\n");
    assert_eq!(app.composer.lines().join("\n"), "edited text");
}

#[test]
fn slash_command_toggles_the_sidebar() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert!(!app.show_sidebar);
    app.dispatch_command("sidebar");
    assert!(app.show_sidebar);
    assert!(app.sidebar_initialized);
    app.dispatch_command("sidebar");
    assert!(!app.show_sidebar);
}

#[test]
fn high_contrast_toggles_the_theme_and_reduces_motion() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.dispatch_command("high-contrast");
    assert_eq!(app.theme_name, "contrast");
    assert!(!app.animations_enabled);
    app.dispatch_command("high-contrast");
    assert_eq!(app.theme_name, "dusk");
    assert!(app.animations_enabled);
}

#[test]
fn appearance_command_toggles_between_light_and_dark() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    assert_eq!(app.theme_name, "dusk");
    let effect = app.dispatch_command("appearance");
    assert_eq!(app.theme_name, "light");
    assert!(app.theme.is_light());
    assert!(matches!(effect, Some(Effect::SavePrefs { .. })));
    app.dispatch_command("appearance");
    assert_eq!(app.theme_name, "dusk");
    assert!(!app.theme.is_light());
}

#[test]
fn theme_picker_live_previews_and_reverts_on_escape() {
    let mut app = AppState::new();
    assert_eq!(app.theme_name, "dusk");
    app.dispatch_command("theme");
    assert!(matches!(app.overlay, Some(Overlay::Themes { .. })));
    app.apply(key(KeyCode::Down));
    assert_ne!(app.theme_name, "dusk");
    let previewed = app.theme_name.clone();
    assert_ne!(app.theme, Theme::dusk());
    app.apply(key(KeyCode::Esc));
    assert_eq!(app.theme_name, "dusk");
    assert_eq!(app.theme, Theme::dusk());
    assert_ne!(app.theme_name, previewed);
}

#[test]
fn theme_picker_enter_keeps_the_theme_and_saves_prefs() {
    let mut app = AppState::new();
    app.dispatch_command("theme");
    app.apply(key(KeyCode::Down));
    let chosen = app.theme_name.clone();
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::SavePrefs { .. })));
    assert_eq!(app.theme_name, chosen);
    assert_eq!(app.prefs.theme.as_deref(), Some(chosen.as_str()));
    assert!(app.overlay.is_none());
}

#[test]
fn undo_reverts_the_last_user_message_into_the_composer() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.loading = Some(String::from("ses_1"));
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"mu","role":"user","sessionId":"ses_1","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"pu","sessionId":"ses_1","messageId":"mu","order":1,"type":"text","text":"do the thing"}]}]"#,
    )
    .unwrap();
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), messages));
    let effect = app.dispatch_command("undo");
    assert!(matches!(effect, Some(Effect::RevertSession { message_id, .. }) if message_id == "mu"));
    assert_eq!(app.composer.lines().join("\n"), "do the thing");
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn undo_aborts_first_when_the_session_is_busy() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.apply(status_event("ses_1", "busy"));
    let effect = app.dispatch_command("undo");
    assert!(matches!(effect, Some(Effect::AbortSession { .. })));
}

#[test]
fn slash_command_redoes_via_unrevert() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    let effect = app.dispatch_command("redo");
    assert!(matches!(effect, Some(Effect::UnrevertSession { .. })));
}
