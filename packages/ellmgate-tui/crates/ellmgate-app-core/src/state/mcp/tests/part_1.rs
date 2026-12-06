use super::*;

#[test]
fn slash_mcp_asks_for_the_inventory_and_opens_the_panel() {
    let mut app = loaded(false);
    assert!(matches!(
        app.dispatch_command("mcp"),
        Some(Effect::LoadMcpInventory)
    ));
    assert!(matches!(app.overlay, Some(Overlay::Mcp(_))));
}

#[test]
fn enter_on_a_ready_server_changes_nothing_because_the_administrator_offers_it() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        effect.is_none(),
        "enter on a ready server must not change policy"
    );
    let toast = app.toast.as_ref().expect("the reason is announced");
    assert!(toast.text.contains("administrator"), "{}", toast.text);
}

#[test]
fn enter_on_a_server_that_needs_authorisation_starts_sign_in() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::McpAuthorize { ref name }) if name == "jira"),
        "Enter must start the same sign-in as a"
    );
    assert!(
        app.toast
            .as_ref()
            .is_some_and(|toast| toast.text.contains("sign you in")),
        "the toast must say sign-in has started"
    );
}

#[test]
fn a_asks_the_engine_to_mint_a_launch_rather_than_opening_the_console() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));
    let effect = app.apply(key(KeyCode::Char('a')));
    assert!(
        matches!(effect, Some(Effect::McpAuthorize { ref name }) if name == "jira"),
        "a must ask the engine for the provider's own consent screen"
    );
}

#[test]
fn a_on_a_ready_server_opens_nothing_and_says_why() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    assert!(app.apply(key(KeyCode::Char('a'))).is_none());
    assert!(app.toast.is_some());
}

#[test]
fn a_needs_no_admin_console_because_a_standard_user_cannot_log_into_one() {
    let mut app = loaded(false);
    app.auth_config = None;
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));
    assert!(
        matches!(
            app.apply(key(KeyCode::Char('a'))),
            Some(Effect::McpAuthorize { .. })
        ),
        "the launch comes from the engine, so no console address is needed"
    );
}

#[test]
fn a_launched_sign_in_says_it_works_once_and_when_it_lapses() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 600_000,
    });
    let toast = app.toast.as_ref().expect("the launch must be announced");
    assert!(toast.text.contains("jira"), "{}", toast.text);
    let notice = app
        .notifications
        .iter()
        .map(|note| note.text.clone())
        .find(|text| text.contains("jira"))
        .expect("the launch must be explained");
    let lower = notice.to_lowercase();
    assert!(lower.contains("once"), "{notice}");
    assert!(lower.contains("10 minutes"), "{notice}");
    assert!(lower.contains("press a"), "{notice}");
}

#[test]
fn every_refusal_reaches_the_developer_in_its_own_words_and_never_as_a_console_link() {
    let mut seen: Vec<String> = Vec::new();
    for refusal in McpAuthorizationRefusal::every() {
        let mut app = loaded(false);
        app.dispatch_command("mcp");
        let effect = app.apply(AppEvent::McpAuthorizationRefused {
            server_name: String::from("jira"),
            refusal,
        });
        assert!(
            effect.is_none(),
            "{refusal:?} must not fall back to opening anything"
        );
        let toast = app.toast.as_ref().expect("a refusal must be announced");
        assert!(
            toast.text.contains(refusal.summary()),
            "{refusal:?}: {}",
            toast.text
        );
        let notice = app
            .notifications
            .last()
            .map(|note| note.text.clone())
            .expect("a refusal must be explained");
        assert!(notice.contains(refusal.guidance()), "{refusal:?}: {notice}");
        assert!(
            !notice.contains("mcp-servers") && !notice.to_lowercase().contains("console"),
            "{refusal:?} must not send a standard user to the admin console: {notice}"
        );
        seen.push(notice);
    }
    let count = seen.len();
    seen.sort();
    seen.dedup();
    assert_eq!(
        count,
        seen.len(),
        "two refusals read the same to a developer"
    );
}

#[test]
fn a_keystroke_after_the_browser_refreshes_at_once_without_waiting_for_the_poll() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 600_000,
    });
    for _ in 0..4 {
        assert!(
            app.apply(AppEvent::Tick).is_none(),
            "the poll is paced: nothing is refetched on every tick"
        );
    }
    app.apply(key(KeyCode::Char('j')));
    assert!(
        matches!(app.apply(AppEvent::Tick), Some(Effect::LoadMcpInventory)),
        "the developer's return refetches the inventory at once"
    );
    app.apply(key(KeyCode::Char('k')));
    assert!(
        app.apply(AppEvent::Tick).is_none(),
        "a second keystroke inside the cooldown must not refetch again"
    );
}

#[test]
fn a_watch_refetches_the_inventory_on_its_own_when_no_key_is_ever_pressed() {
    let mut app = watching(600_000);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS - 1),
        0,
        "the poll must not fire before its interval is up"
    );
    assert_eq!(
        inventory_loads_over(&mut app, 1),
        1,
        "returning to a terminal is not a keystroke: the watch must refetch on its own"
    );
}

#[test]
fn a_watch_keeps_polling_across_intervals_until_the_answer_changes() {
    let mut app = watching(600_000);
    for round in 1..=3 {
        assert_eq!(
            inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS),
            1,
            "round {round}: one refetch per interval, no more and no less"
        );
        app.apply(AppEvent::McpInventory(Box::new(
            crate::test_support::mcp_inventory(&inventory_json(false)),
        )));
    }
}

#[test]
fn a_watch_never_asks_for_a_second_inventory_while_one_is_still_in_flight() {
    let mut app = watching(600_000);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 4),
        0,
        "a slow or failing inventory must never stack up a queue of requests"
    );
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(false)),
    )));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS - 1),
        0,
        "a late answer must not be chased by a refetch on the very next tick"
    );
    assert_eq!(
        inventory_loads_over(&mut app, 1),
        1,
        "the poll picks up again once the answer lands"
    );
}

#[test]
fn typing_after_an_answer_lands_is_not_a_refetch_on_every_keystroke() {
    let mut app = watching(600_000);
    app.apply(key(KeyCode::Char('j')));
    assert!(matches!(
        app.apply(AppEvent::Tick),
        Some(Effect::LoadMcpInventory)
    ));
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(false)),
    )));
    for _ in 0..MCP_WATCH_REFRESH_TICKS - 1 {
        app.apply(key(KeyCode::Char('j')));
        assert!(
            app.apply(AppEvent::Tick).is_none(),
            "a developer typing in the terminal is not a request per keystroke"
        );
    }
}

#[test]
fn a_watch_stops_polling_the_moment_the_server_is_no_longer_pending() {
    let mut app = watching(600_000);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&authorised_json()),
    )));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "the outcome is known: polling on is a bug"
    );
}

#[test]
fn a_watch_stops_polling_when_the_sign_in_link_expires() {
    let mut app = watching(u64::from(MCP_WATCH_REFRESH_TICKS + 4) * TICK_MS);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(false)),
    )));
    assert_eq!(inventory_loads_over(&mut app, 4), 0);
    let notice = app
        .notifications
        .last()
        .map(|note| note.text.clone())
        .expect("a lapsed link must be announced");
    assert!(notice.to_lowercase().contains("expired"), "{notice}");
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "an expired watch must not keep polling"
    );
}

#[test]
fn a_lapsed_launch_tells_the_developer_to_press_a_again() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 500,
    });
    for _ in 0..3 {
        app.apply(AppEvent::Tick);
    }
    let notice = app
        .notifications
        .last()
        .map(|note| note.text.clone())
        .expect("a lapsed link must be announced");
    assert!(notice.to_lowercase().contains("expired"), "{notice}");
    assert!(notice.to_lowercase().contains("press a"), "{notice}");
    app.apply(key(KeyCode::Char('j')));
    assert!(
        app.apply(AppEvent::Tick).is_none(),
        "a lapsed launch stops watching for a return"
    );
}

#[test]
fn a_completed_authorisation_is_announced_and_stops_the_watch() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 600_000,
    });
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&authorised_json()),
    )));
    let toast = app.toast.as_ref().expect("success must be announced");
    assert!(toast.text.contains("jira"), "{}", toast.text);
    assert!(
        toast.text.to_lowercase().contains("authoris"),
        "{}",
        toast.text
    );
    app.apply(key(KeyCode::Char('j')));
    assert!(
        app.apply(AppEvent::Tick).is_none(),
        "a finished authorisation stops watching for a return"
    );
}

#[test]
fn a_server_excluded_by_governance_is_in_the_panel_and_a_does_not_pretend_to_fix_it() {
    let mut app = AppState::new();
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));

    assert_eq!(
        app.mcp
            .as_ref()
            .and_then(|inventory| inventory.state_of("jira")),
        Some(McpState::Unavailable),
        "a configured server must be visible even when policy is not offering it"
    );
    assert!(
        app.apply(key(KeyCode::Char('a'))).is_none(),
        "a must not mint a sign-in that cannot make this server usable"
    );
    let toast = app.toast.as_ref().expect("the refusal must be explained");
    assert!(toast.text.contains("jira"), "{}", toast.text);
    assert!(
        toast.text.contains("does not need authorisation"),
        "{}",
        toast.text
    );
}

#[test]
fn enter_on_a_governance_excluded_server_says_why_rather_than_toggling_it() {
    let mut app = AppState::new();
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));

    assert!(
        app.apply(key(KeyCode::Enter)).is_none(),
        "there is nothing to withhold or offer on a server the gateway is not offering"
    );
    let toast = app.toast.as_ref().expect("the refusal must be explained");
    assert!(toast.text.contains("jira"), "{}", toast.text);
}

#[test]
fn a_sign_in_that_lands_on_an_excluded_server_is_never_announced_as_authorised() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 600_000,
    });
    app.toast = None;
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    assert!(
        app.toast.is_none(),
        "policy still withholding every tool is not a completed authorisation"
    );
}

#[test]
fn a_sign_in_whose_catalogue_has_not_landed_yet_keeps_watching_until_it_does() {
    let mut app = watching(600_000);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    app.toast = None;
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    assert!(
        app.toast.is_none(),
        "a server with no offered tools has not been authorised"
    );
    for round in 1..=3 {
        assert_eq!(
            inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS),
            1,
            "round {round}: unavailable straight after a sign-in is a not yet, not a no"
        );
        app.apply(AppEvent::McpInventory(Box::new(
            crate::test_support::mcp_inventory(&excluded_json()),
        )));
    }
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&authorised_json()),
    )));
    let toast = app
        .toast
        .as_ref()
        .expect("the catalogue landing must be announced");
    assert!(
        toast.text.to_lowercase().contains("authoris"),
        "{}",
        toast.text
    );
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "ready is the settled outcome: polling on is a bug"
    );
}

#[test]
fn a_sign_in_onto_a_server_the_developer_withheld_settles_without_claiming_success() {
    let mut app = watching(600_000);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    app.toast = None;
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&withheld_json()),
    )));
    assert!(
        app.toast.is_none(),
        "a server the developer is withholding has not been announced as usable"
    );
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "the developer's own withhold is a settled no, not something to poll for"
    );
}

#[test]
fn a_watch_that_lapses_after_the_sign_in_worked_never_blames_the_link() {
    let mut app = watching(u64::from(MCP_WATCH_REFRESH_TICKS * 2 + 4) * TICK_MS);
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS + 4);
    let notice = app
        .notifications
        .last()
        .map(|note| note.text.clone())
        .expect("a watch that gives up must say so");
    let lower = notice.to_lowercase();
    assert!(
        !lower.contains("expired"),
        "the link was used successfully: {notice}"
    );
    assert!(lower.contains("signed in"), "{notice}");
    assert!(lower.contains("press r"), "{notice}");
}

#[test]
fn an_open_panel_refetches_while_the_gateway_still_owes_an_answer_and_goes_quiet_after() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    for round in 1..=3 {
        assert_eq!(
            inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS),
            1,
            "round {round}: an open panel keeps its own rows true without a keystroke"
        );
        app.apply(AppEvent::McpInventory(Box::new(
            crate::test_support::mcp_inventory(&excluded_json()),
        )));
    }
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&authorised_json()),
    )));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "every server settled: the panel must cost no more traffic than a closed one"
    );
}

#[test]
fn an_open_panel_waiting_only_on_the_developer_polls_for_nothing() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(false)),
    )));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "a server that needs a sign-in changes when a is pressed, not on a timer"
    );
}

#[test]
fn a_closed_panel_never_polls_however_unsettled_the_plane_is() {
    let mut app = loaded(false);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "nothing is on screen, so there is nothing to keep true"
    );
    app.apply(AppEvent::McpInventory(
        Box::new(McpInventory::unreachable()),
    ));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 3),
        0,
        "an unreachable engine must not be polled by a client showing nothing"
    );
}

#[test]
fn an_open_panel_never_stacks_a_second_request_on_a_slow_one() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 4),
        0,
        "a slow or failing inventory must never stack up a queue of requests"
    );
}

#[test]
fn an_open_panel_does_not_double_up_on_a_watch_that_is_already_polling() {
    let mut app = watching(600_000);
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&excluded_json()),
    )));
    for round in 1..=3 {
        assert_eq!(
            inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS),
            1,
            "round {round}: one refetch per interval, never one per watcher"
        );
        app.apply(AppEvent::McpInventory(Box::new(
            crate::test_support::mcp_inventory(&excluded_json()),
        )));
    }
    assert_eq!(inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS), 1);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_WATCH_REFRESH_TICKS * 4),
        0,
        "the panel must never chase a request the watch already has in flight"
    );
}

#[test]
fn a_server_that_ends_up_down_is_never_announced_as_authorised() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from("jira"),
        expires_in_ms: 600_000,
    });
    app.toast = None;
    let mut value = authorised_json();
    value["servers"][1]["status"] = json!("failed");
    value["servers"][1]["code"] = json!("mcp_server_unavailable");
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&value),
    )));
    assert!(
        app.toast.is_none(),
        "an unavailable server has not been authorised"
    );
}

#[test]
fn the_launch_url_reaches_the_browser_and_no_toast_notification_or_panel() {
    const TOKEN: &str = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk";
    let now_ms = 1_785_059_478_377;
    let launch = crate::mcp::authorisation::launch_from_reply(
        "jira",
        200,
        None,
        Some(&ellmgate_engine_api::mcp::McpAuthorizationStarted {
            flow_id: String::from("abc"),
            server_name: String::from("jira"),
            launch_url: format!("https://gateway.example/mcp/oauth/launch/abc?lt={TOKEN}"),
            expires_at: ellmgate_engine_api::Timestamp::parse("2026-07-26T10:01:18.377Z")
                .expect("a valid expiry"),
        }),
        now_ms,
    )
    .expect("a well formed grant");

    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(AppEvent::McpAuthorizationLaunched {
        server_name: String::from(launch.server_name()),
        expires_in_ms: launch.expires_in_ms(),
    });
    app.dispatch_command("debug");
    let mut rendered: Vec<String> = app
        .notifications
        .iter()
        .map(|note| note.text.clone())
        .collect();
    if let Some(toast) = app.toast.as_ref() {
        rendered.push(toast.text.clone());
    }
    if let Some(Overlay::Info { lines, .. }) = &app.overlay {
        rendered.extend(lines.clone());
    }
    for text in rendered {
        assert!(
            !text.contains(TOKEN),
            "a launch token must never be kept: {text}"
        );
        assert!(
            !text.contains("https://gateway.example"),
            "a launch url must never be kept: {text}"
        );
    }
}

#[test]
fn x_confirms_before_it_revokes_anything() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    assert!(
        app.apply(key(KeyCode::Char('x'))).is_none(),
        "revocation is destructive: the key press alone must never revoke"
    );
    let body = match &app.overlay {
        Some(Overlay::Confirm(state)) => state.body.clone(),
        _ => panic!("x must raise the confirmation this surface already uses"),
    };
    let lower = body.to_lowercase();
    assert!(lower.contains("revoke"), "{body}");
    assert!(
        lower.contains("every client"),
        "the confirmation must say the blast radius is the account, not this workspace: {body}"
    );
}

#[test]
fn declining_the_confirmation_revokes_nothing() {
    for decline in [KeyCode::Char('n'), KeyCode::Esc, KeyCode::Enter] {
        let mut app = loaded(false);
        app.dispatch_command("mcp");
        app.apply(key(KeyCode::Char('x')));
        assert!(
            app.apply(key(decline)).is_none(),
            "{decline:?} must not revoke: Enter defaults to no"
        );
        assert!(!matches!(app.overlay, Some(Overlay::Confirm(_))));
    }
}

#[test]
fn confirming_revokes_and_puts_the_developer_back_in_the_panel() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Char('x')));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::McpRevokeCredential { ref name }) if name == "context7"),
        "confirming must ask the engine to revoke the stored credential"
    );
    assert!(
        matches!(app.overlay, Some(Overlay::Mcp(_))),
        "the panel comes back so the result lands somewhere the developer is looking"
    );
}
