use super::*;

fn refresh_key(server: &str, user: u128) -> McpCredentialKey {
    McpCredentialKey::new(
        TenantId::new(uuid::Uuid::nil()),
        UserId::new(uuid::Uuid::from_u128(user)),
        McpServerId::parse(server).expect("server id"),
        McpCredentialPurpose::default_purpose(),
    )
}

#[test]
fn one_credential_key_yields_one_refresh_lock_and_two_keys_never_share_one() {
    let locks = RefreshLocks::default();
    let key = refresh_key("github", 1);

    let first = refresh_lock_in(&locks, &key);
    let second = refresh_lock_in(&locks, &key);
    assert!(
        Arc::ptr_eq(&first, &second),
        "two resolutions of one credential must contend for the same lock, or both would \
         spend the same refresh token"
    );

    for other in [refresh_key("jira", 1), refresh_key("github", 2)] {
        assert!(
            !Arc::ptr_eq(&first, &refresh_lock_in(&locks, &other)),
            "a different credential must not be serialised behind this one"
        );
    }
}

#[tokio::test]
async fn a_held_refresh_lock_keeps_the_second_holder_out_until_it_is_released() {
    let locks = RefreshLocks::default();
    let key = refresh_key("github", 1);
    let first = refresh_lock_in(&locks, &key);
    let second = refresh_lock_in(&locks, &key);

    let guard = first.lock().await;
    assert!(
        second.try_lock().is_err(),
        "the second arrival must wait for the in-flight refresh instead of starting its own"
    );
    drop(guard);
    assert!(
        second.try_lock().is_ok(),
        "the lock must be released once the refresh completes"
    );
}

#[test]
fn pruning_the_lock_registry_never_drops_a_lock_a_refresh_still_holds() {
    let locks = RefreshLocks::default();
    let live = refresh_key("github", 1);
    let held = refresh_lock_in(&locks, &live);

    for index in 0..=REFRESH_LOCK_PRUNE_THRESHOLD {
        let _ = refresh_lock_in(&locks, &refresh_key("jira", 1000 + index as u128));
    }

    assert!(
        Arc::ptr_eq(&held, &refresh_lock_in(&locks, &live)),
        "pruning must keep every lock that a refresh is still holding, otherwise a second \
         arrival takes a fresh lock and refreshes in parallel"
    );
    assert!(
        locks
            .lock()
            .map(|guard| guard.len() <= REFRESH_LOCK_PRUNE_THRESHOLD + 1)
            .unwrap_or(false),
        "the registry must stay bounded"
    );
}

#[test]
fn a_credential_with_no_expiry_is_never_treated_as_stale() {
    assert!(!access_needs_refresh(None, Utc::now()));
}

#[test]
fn expiry_inside_the_skew_window_is_refreshed_early() {
    let now = Utc::now();
    assert!(access_needs_refresh(
        Some(now + Duration::seconds(ACCESS_TOKEN_REFRESH_SKEW_SECONDS - 1)),
        now
    ));
    assert!(access_needs_refresh(Some(now - Duration::hours(1)), now));
    assert!(!access_needs_refresh(
        Some(now + Duration::seconds(ACCESS_TOKEN_REFRESH_SKEW_SECONDS + 1)),
        now
    ));
}

#[test]
fn summary_state_prefers_reauthentication_over_a_silent_call_time_failure() {
    let now = Utc::now();
    let base = McpCredentialSummaryRow {
        mcp_server_id: "github".to_string(),
        purpose: "mcp_access".to_string(),
        audience: "https://mcp.example.com/mcp".to_string(),
        issuer: None,
        audience_binding: "gateway_only".to_string(),
        token_type: "bearer".to_string(),
        scope: None,
        has_access_token: true,
        access_token_expires_at: Some(now - Duration::hours(1)),
        has_refresh_token: false,
        refresh_token_expires_at: None,
        rotation_generation: 0,
        revoked_at: None,
        created_at: now,
        updated_at: now,
    };
    let status = summary_to_status(base, now).expect("status");
    assert_eq!(status.state, McpCredentialState::ReauthenticationRequired);
    assert!(!status.refreshable);
}

#[test]
fn an_expired_access_token_with_a_live_refresh_token_is_still_active() {
    let now = Utc::now();
    let row = McpCredentialSummaryRow {
        mcp_server_id: "github".to_string(),
        purpose: "mcp_access".to_string(),
        audience: "https://mcp.example.com/mcp".to_string(),
        issuer: None,
        audience_binding: "gateway_only".to_string(),
        token_type: "bearer".to_string(),
        scope: Some("repo".to_string()),
        has_access_token: true,
        access_token_expires_at: Some(now - Duration::hours(1)),
        has_refresh_token: true,
        refresh_token_expires_at: Some(now + Duration::days(30)),
        rotation_generation: 4,
        revoked_at: None,
        created_at: now,
        updated_at: now,
    };
    let status = summary_to_status(row, now).expect("status");
    assert_eq!(status.state, McpCredentialState::Active);
    assert!(status.refreshable);
}

#[test]
fn a_revoked_row_reports_revoked_even_when_timestamps_look_live() {
    let now = Utc::now();
    let row = McpCredentialSummaryRow {
        mcp_server_id: "github".to_string(),
        purpose: "mcp_access".to_string(),
        audience: "https://mcp.example.com/mcp".to_string(),
        issuer: None,
        audience_binding: "gateway_only".to_string(),
        token_type: "bearer".to_string(),
        scope: None,
        has_access_token: false,
        access_token_expires_at: Some(now + Duration::days(1)),
        has_refresh_token: false,
        refresh_token_expires_at: None,
        rotation_generation: 1,
        revoked_at: Some(now),
        created_at: now,
        updated_at: now,
    };
    let status = summary_to_status(row, now).expect("status");
    assert_eq!(status.state, McpCredentialState::Revoked);
}
