use super::*;

#[test]
fn enter_never_revokes_and_x_revokes_only_after_confirmation() {
    let mut withhold = loaded(false);
    withhold.dispatch_command("mcp");
    let toggled = withhold.apply(key(KeyCode::Enter));
    assert!(
        !matches!(toggled, Some(Effect::McpRevokeCredential { .. })),
        "enter must never revoke a credential"
    );
    let withhold_toast = withhold
        .toast
        .as_ref()
        .expect("enter announces why nothing changed");

    let mut revoke = loaded(false);
    revoke.dispatch_command("mcp");
    revoke.apply(key(KeyCode::Char('x')));
    let revoked = revoke.apply(key(KeyCode::Char('y')));
    assert!(matches!(revoked, Some(Effect::McpRevokeCredential { .. })));
    let revoke_toast = revoke
        .toast
        .as_ref()
        .expect("the revocation announces itself");
    assert!(
        revoke_toast.text.to_lowercase().contains("stored sign-in"),
        "{}",
        revoke_toast.text
    );
    assert_ne!(
        withhold_toast.text, revoke_toast.text,
        "the two actions must never read the same to a developer"
    );
}

#[test]
fn x_on_a_server_awaiting_authorisation_says_there_is_nothing_stored_to_revoke() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Down));
    assert!(app.apply(key(KeyCode::Char('x'))).is_none());
    assert!(!matches!(app.overlay, Some(Overlay::Confirm(_))));
    let toast = app.toast.as_ref().expect("the refusal must be announced");
    let lower = toast.text.to_lowercase();
    assert!(lower.contains("no stored sign-in"), "{}", toast.text);
    assert!(lower.contains("press a"), "{}", toast.text);
}

#[test]
fn a_revocation_that_found_nothing_stored_never_claims_one_was_deleted() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    let effect = app.apply(AppEvent::McpCredentialRevoked {
        server_name: String::from("context7"),
        nothing_stored: true,
    });
    assert!(
        matches!(effect, Some(Effect::LoadMcpInventory)),
        "the row is reconciled through the refresh path the panel already has"
    );
    let notice = app
        .notifications
        .last()
        .map(|note| note.text.clone())
        .expect("the outcome must be explained");
    let lower = notice.to_lowercase();
    assert!(lower.contains("nothing was revoked"), "{notice}");
    assert!(!lower.contains("was deleted"), "{notice}");

    let mut real = loaded(false);
    real.dispatch_command("mcp");
    real.apply(AppEvent::McpCredentialRevoked {
        server_name: String::from("context7"),
        nothing_stored: false,
    });
    let deleted = real
        .notifications
        .last()
        .map(|note| note.text.clone())
        .expect("the outcome must be explained");
    assert!(deleted.to_lowercase().contains("deleted"), "{deleted}");
    assert_ne!(notice, deleted);
}

#[test]
fn every_revocation_refusal_reaches_the_developer_in_its_own_words() {
    let mut seen: Vec<String> = Vec::new();
    for refusal in McpRevocationRefusal::every() {
        let mut app = loaded(false);
        app.dispatch_command("mcp");
        let effect = app.apply(AppEvent::McpRevocationRefused {
            server_name: String::from("context7"),
            refusal,
        });
        assert!(effect.is_none(), "{refusal:?} must not act on a refusal");
        let toast = app.toast.as_ref().expect("a refusal must be announced");
        assert!(toast.text.contains(refusal.summary()), "{}", toast.text);
        let notice = app
            .notifications
            .last()
            .map(|note| note.text.clone())
            .expect("a refusal must be explained");
        assert!(notice.contains(refusal.guidance()), "{refusal:?}: {notice}");
        assert!(
            !notice.to_lowercase().contains("console"),
            "{refusal:?}: {notice}"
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
fn t_expands_the_selected_servers_tools_and_r_refetches_the_inventory() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Char('t')));
    let expanded = match &app.overlay {
        Some(Overlay::Mcp(panel)) => panel
            .rows()
            .iter()
            .any(|row| matches!(row, McpRow::Tool { .. })),
        _ => false,
    };
    assert!(expanded, "t must reveal the tool rows");
    assert!(matches!(
        app.apply(key(KeyCode::Char('r'))),
        Some(Effect::LoadMcpInventory)
    ));
}

#[test]
fn esc_closes_the_panel_and_q_does_too() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Esc));
    assert!(app.overlay.is_none());
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Char('q')));
    assert!(app.overlay.is_none());
}

#[test]
fn a_fresh_inventory_refreshes_an_open_panel_in_place() {
    let mut app = loaded(false);
    app.dispatch_command("mcp");
    app.apply(key(KeyCode::Char('t')));
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(true)),
    )));
    match &app.overlay {
        Some(Overlay::Mcp(panel)) => {
            assert!(
                panel
                    .rows()
                    .iter()
                    .any(|row| matches!(row, McpRow::Banner { .. })),
                "the reopened panel must carry the new plane state"
            );
            assert!(
                panel
                    .rows()
                    .iter()
                    .any(|row| matches!(row, McpRow::Tool { .. })),
                "the expansion must survive the refresh"
            );
        }
        _ => panic!("the panel must stay open"),
    }
}

#[test]
fn the_footer_station_is_silent_until_mcp_is_not_nominal() {
    let mut app = AppState::new();
    assert!(
        app.mcp_station().is_none(),
        "nothing loaded, nothing to say"
    );
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&json!({
            "generation": 1,
            "maxAgeSeconds": 300,
            "ageMs": 5,
            "stale": false,
            "servers": [
                {
                    "serverName": "github",
                    "status": "connected",
                    "toolCount": 1
                }
            ],
            "tools": [],
            "serversPendingAuthorization": [],
            "loaded": true
        })),
    )));
    assert!(app.mcp_station().is_none());
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(true)),
    )));
    let station = app.mcp_station().expect("a stale plane is not nominal");
    assert_eq!(station.tone, McpTone::Error);
}

#[test]
fn an_unreachable_engine_leaves_the_panel_usable_and_explains_itself() {
    let mut app = AppState::new();
    app.apply(AppEvent::McpInventory(
        Box::new(McpInventory::unreachable()),
    ));
    app.dispatch_command("mcp");
    match &app.overlay {
        Some(Overlay::Mcp(panel)) => {
            assert!(
                panel
                    .rows()
                    .iter()
                    .any(|row| matches!(row, McpRow::Banner { .. }))
            );
        }
        _ => panic!("the panel must still open"),
    }
    assert!(app.apply(key(KeyCode::Enter)).is_none());
}

#[test]
fn the_debug_overlay_reports_every_state_rather_than_two_counters() {
    let mut app = loaded(false);
    app.dispatch_command("debug");
    let lines = match &app.overlay {
        Some(Overlay::Info { lines, .. }) => lines.clone(),
        _ => panic!("debug opens an info overlay"),
    };
    let mcp = lines
        .iter()
        .find(|line| line.starts_with("mcp"))
        .expect("debug still reports mcp");
    assert!(mcp.contains(McpState::NeedsAuth.label()), "{mcp}");
    assert!(!mcp.contains("failed"), "{mcp}");
}

#[test]
fn a_plane_that_goes_stale_mid_session_announces_itself_without_waiting_for_the_panel() {
    let mut app = loaded(false);
    assert!(app.toast.is_none());
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(true)),
    )));
    let toast = app.toast.as_ref().expect("a regression must be announced");
    assert!(toast.text.contains("mcp"), "{}", toast.text);
    assert!(
        app.notifications
            .iter()
            .any(|note| note.text.contains("local tools")),
        "the notification must say local tools keep working"
    );
}

#[test]
fn the_first_inventory_of_a_session_never_toasts_however_bad_it_is() {
    let mut app = AppState::new();
    app.apply(AppEvent::McpInventory(
        Box::new(McpInventory::unreachable()),
    ));
    assert!(app.toast.is_none());
    assert!(app.notifications.is_empty());
}

#[test]
fn recovering_from_a_stale_plane_says_so_too() {
    let mut app = loaded(true);
    app.toast = None;
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&inventory_json(false)),
    )));
    let toast = app.toast.as_ref().expect("a recovery must be announced");
    assert!(toast.text.contains("mcp"), "{}", toast.text);
}

#[test]
fn a_stale_policy_is_refetched_in_the_background_with_the_panel_closed() {
    let mut app = loaded(true);
    assert!(app.overlay.is_none());
    assert_eq!(
        inventory_loads_over(&mut app, MCP_BACKGROUND_REFRESH_TICKS - 1),
        0,
        "the background refetch is paced, not run on every tick"
    );
    assert_eq!(inventory_loads_over(&mut app, 1), 1);
    assert_eq!(
        inventory_loads_over(&mut app, MCP_BACKGROUND_REFRESH_TICKS * 3),
        0,
        "no second refetch while the first is still in flight"
    );
}

#[test]
fn a_fresh_policy_is_not_polled_in_the_background() {
    let mut app = loaded(false);
    app.apply(AppEvent::McpInventory(Box::new(
        crate::test_support::mcp_inventory(&json!({
            "generation": 1,
            "maxAgeSeconds": 300,
            "ageMs": 42,
            "stale": false,
            "servers": [
                {
                    "serverName": "context7",
                    "status": "connected",
                    "toolCount": 1
                }
            ],
            "tools": [],
            "serversPendingAuthorization": [],
            "loaded": true
        })),
    )));
    assert_eq!(
        inventory_loads_over(&mut app, MCP_BACKGROUND_REFRESH_TICKS * 2),
        0
    );
}
