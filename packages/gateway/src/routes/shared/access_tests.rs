use axum::extract::{Path, State};
use ellmgate_gateway_api::share::{
    AudienceKinds, SharePolicySummary, SharePolicyView, UpdateShareRequest,
};

use super::*;
use crate::error::ForbiddenReason;
use crate::routes::shared::{
    SHARE_AUDIENCE_ON_LEGAL_HOLD, share_access_for, update_share_access_for, validate_update_body,
};

fn update_for(users: Vec<Uuid>) -> UpdateShareRequest {
    UpdateShareRequest {
        grants: ShareGrants {
            users,
            roles: vec![],
            departments: vec![],
        },
    }
}

fn policy() -> SharePolicySummary {
    SharePolicySummary {
        enabled: true,
        default_ttl_days: 30,
        max_ttl_days: 90,
        allowed_purposes: vec![SharePurpose::Colleague, SharePurpose::Support],
        audience: AudienceKinds {
            users: true,
            roles: true,
            departments: true,
            include_sub_departments: true,
        },
        support_role_ids: vec![],
        owner_can_download: true,
    }
}

#[test]
fn an_update_needs_at_least_one_entry_and_stays_within_the_limits() {
    assert!(matches!(
        validate_update_body(&update_for(vec![])),
        Err(GatewayError::BadRequest(_))
    ));
    assert!(matches!(
        validate_update_body(&update_for(vec![Uuid::nil(); 201])),
        Err(GatewayError::BadRequest(_))
    ));
    assert!(validate_update_body(&update_for(vec![Uuid::nil()])).is_ok());
}

#[test]
fn the_update_body_refuses_unknown_fields() {
    let parsed: std::result::Result<UpdateShareRequest, _> =
        serde_json::from_str(r#"{"grants":{"users":[]},"expiresAt":"2030-01-01T00:00:00Z"}"#);
    assert!(parsed.is_err());
}

#[test]
fn sharing_is_allowed_only_when_the_policy_lets_someone_be_reached() {
    assert!(SharePolicyView::from(policy()).sharing_allowed);
    let disabled = SharePolicySummary {
        enabled: false,
        ..policy()
    };
    assert!(!SharePolicyView::from(disabled).sharing_allowed);
    let nobody = SharePolicySummary {
        allowed_purposes: vec![SharePurpose::Colleague],
        audience: AudienceKinds::default(),
        ..policy()
    };
    assert!(!SharePolicyView::from(nobody).sharing_allowed);
    let support_without_roles = SharePolicySummary {
        allowed_purposes: vec![SharePurpose::Support],
        ..policy()
    };
    assert!(!SharePolicyView::from(support_without_roles).sharing_allowed);
    let support_with_roles = SharePolicySummary {
        allowed_purposes: vec![SharePurpose::Support],
        support_role_ids: vec![Uuid::nil()],
        audience: AudienceKinds::default(),
        ..policy()
    };
    assert!(SharePolicyView::from(support_with_roles).sharing_allowed);
}

#[test]
fn downloads_follow_their_own_setting_and_not_sharing() {
    assert!(SharePolicyView::from(policy()).download_allowed);
    let sharing_off = SharePolicySummary {
        enabled: false,
        ..policy()
    };
    let view = SharePolicyView::from(sharing_off);
    assert!(view.download_allowed);
    assert!(!view.sharing_allowed);
    let downloads_off = SharePolicySummary {
        owner_can_download: false,
        ..policy()
    };
    let view = SharePolicyView::from(downloads_off);
    assert!(!view.download_allowed);
    assert!(view.sharing_allowed);
}

async fn listed_as_shared(f: &Fixture, caller: &AuthedUser) -> Option<bool> {
    crate::routes::sessions::get(
        caller.clone(),
        State(f.db.clone()),
        State(f.kek.clone()),
        Path(f.session_id),
    )
    .await
    .ok()
    .map(|reply| reply.0.data.shared)
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn the_owner_reads_and_changes_who_has_access() {
    let Some(f) = fixture().await else { return };
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(false));
    let missing = share_access_for(&f.db, &f.console, &f.owner, f.session_id).await;
    assert!(matches!(missing, Err(GatewayError::NotFound)));

    let info = share_with_colleague(&f).await;
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(true));
    let access = share_access_for(&f.db, &f.console, &f.owner, f.session_id)
        .await
        .expect("owner reads access");
    assert_eq!(access.share_id, info.share_id);
    assert_eq!(access.export_id, info.export_id);
    assert!(access.expires_at <= info.expires_at);
    assert_eq!(
        access
            .audience
            .iter()
            .map(|entry| entry.id)
            .collect::<Vec<_>>(),
        vec![f.colleague.user().as_uuid()]
    );

    let changed = update_share_access_for(
        &f.db,
        &f.console,
        &f.owner,
        f.session_id,
        &update_for(vec![f.outsider.user().as_uuid()]),
    )
    .await
    .expect("owner changes access");
    assert_eq!(changed.audience[0].id, f.outsider.user().as_uuid());
    view_share_for(&f.db, &f.kek, &f.console, &f.outsider, info.share_id)
        .await
        .expect("the added person can open the link");
    let removed = view_share_for(&f.db, &f.kek, &f.console, &f.colleague, info.share_id).await;
    assert!(matches!(removed, Err(GatewayError::NotFound)));

    revoke_share_for(&f.db, &f.console, &f.owner, f.session_id)
        .await
        .expect("stop sharing");
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(false));
    let after = share_access_for(&f.db, &f.console, &f.owner, f.session_id).await;
    assert!(matches!(after, Err(GatewayError::NotFound)));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_peer_or_a_foreign_tenant_user_never_reads_or_changes_the_audience() {
    let Some(f) = fixture().await else { return };
    share_with_colleague(&f).await;
    let foreign = AuthedUser::for_test(
        TenantId::new(Uuid::new_v4()),
        UserId::new(f.owner.user().as_uuid()),
    );
    for caller in [&f.colleague, &f.outsider, &foreign] {
        let read = share_access_for(&f.db, &f.console, caller, f.session_id).await;
        assert!(matches!(read, Err(GatewayError::NotFound)));
        let change = update_share_access_for(
            &f.db,
            &f.console,
            caller,
            f.session_id,
            &update_for(vec![caller.user().as_uuid()]),
        )
        .await;
        assert!(matches!(change, Err(GatewayError::NotFound)));
        assert_eq!(listed_as_shared(&f, caller).await, None);
    }
    assert!(f.console.updates.lock().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_held_copy_keeps_its_audience_and_an_ended_export_stops_counting_as_shared() {
    let Some(f) = fixture().await else { return };
    share_with_colleague(&f).await;
    f.console.legal_hold.store(true, Ordering::SeqCst);
    let held = update_share_access_for(
        &f.db,
        &f.console,
        &f.owner,
        f.session_id,
        &update_for(vec![f.outsider.user().as_uuid()]),
    )
    .await;
    assert!(
        matches!(held, Err(GatewayError::Refused(refusal)) if refusal == SHARE_AUDIENCE_ON_LEGAL_HOLD)
    );
    let read = share_access_for(&f.db, &f.console, &f.owner, f.session_id)
        .await
        .expect("a held share still shows its audience");
    assert!(read.legal_hold);
    f.console.legal_hold.store(false, Ordering::SeqCst);

    f.console.revoked.store(true, Ordering::SeqCst);
    let ended = update_share_access_for(
        &f.db,
        &f.console,
        &f.owner,
        f.session_id,
        &update_for(vec![f.outsider.user().as_uuid()]),
    )
    .await;
    assert!(matches!(ended, Err(GatewayError::NotFound)));
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(false));
    assert!(f.console.updates.lock().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn an_admin_revoke_seen_on_read_retires_the_local_share() {
    let Some(f) = fixture().await else { return };
    share_with_colleague(&f).await;
    f.console.revoked.store(true, Ordering::SeqCst);
    let read = share_access_for(&f.db, &f.console, &f.owner, f.session_id).await;
    assert!(matches!(read, Err(GatewayError::NotFound)));
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(false));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_console_outage_changes_nothing_and_a_bot_is_refused() {
    let Some(f) = fixture().await else { return };
    share_with_colleague(&f).await;
    f.console.outage.store(true, Ordering::SeqCst);
    let read = share_access_for(&f.db, &f.console, &f.owner, f.session_id).await;
    assert!(matches!(read, Err(GatewayError::AdminConsoleUnavailable)));
    let change = update_share_access_for(
        &f.db,
        &f.console,
        &f.owner,
        f.session_id,
        &update_for(vec![f.outsider.user().as_uuid()]),
    )
    .await;
    assert!(matches!(change, Err(GatewayError::AdminConsoleUnavailable)));
    f.console.outage.store(false, Ordering::SeqCst);
    assert_eq!(listed_as_shared(&f, &f.owner).await, Some(true));

    let delegation = gateway_core::bot_delegation::Delegation::new(
        crate::test_support::delegation::grant(&[], &[]),
    )
    .unwrap_or_else(|| panic!("delegation fixture"));
    let bot = crate::test_support::delegation::delegated_user(
        f.owner.tenant(),
        f.owner.user(),
        Some(delegation),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"));
    for outcome in [
        share_access_for(&f.db, &f.console, &bot, f.session_id).await,
        update_share_access_for(
            &f.db,
            &f.console,
            &bot,
            f.session_id,
            &update_for(vec![f.outsider.user().as_uuid()]),
        )
        .await,
    ] {
        assert!(matches!(
            outcome,
            Err(GatewayError::Forbidden(ForbiddenReason::BotScope))
        ));
    }
}
