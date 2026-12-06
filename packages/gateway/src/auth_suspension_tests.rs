use crate::admin::UserStatus;
use crate::error::{ForbiddenReason, GatewayError, TokenRejection};
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn user() -> crate::auth::AuthedUser {
    crate::auth::AuthedUser::for_test(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
    )
}

fn reauth() -> GatewayError {
    GatewayError::TokenRejected(TokenRejection::ReauthenticationRequired)
}

fn admin_answering(status: Option<UserStatus>) -> FakeAdmin {
    FakeAdmin {
        user_status: status,
        ..FakeAdmin::default()
    }
}

#[tokio::test]
async fn a_bearer_refused_for_its_credential_epoch_is_explained_as_a_suspension() {
    let admin = admin_answering(Some(UserStatus {
        enabled: true,
        tenant_enabled: true,
        suspended: true,
    }));
    let explained = super::suspension_explains(&admin, &user(), reauth()).await;
    assert!(matches!(
        explained,
        GatewayError::Forbidden(ForbiddenReason::AccountSuspended)
    ));
    assert_eq!(explained.status().as_u16(), 403);
    assert_eq!(explained.house_code(), "account_suspended");
}

#[tokio::test]
async fn an_epoch_refusal_for_an_active_user_or_an_unreadable_status_keeps_its_code() {
    for status in [
        Some(UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        }),
        None,
    ] {
        let explained =
            super::suspension_explains(&admin_answering(status.clone()), &user(), reauth()).await;
        assert!(
            matches!(
                explained,
                GatewayError::TokenRejected(TokenRejection::ReauthenticationRequired)
            ),
            "{status:?}"
        );
    }
}

#[tokio::test]
async fn an_epoch_refusal_for_a_disabled_user_is_explained_as_user_disabled() {
    let admin = admin_answering(Some(UserStatus {
        enabled: false,
        tenant_enabled: true,
        suspended: false,
    }));
    let explained = super::suspension_explains(&admin, &user(), reauth()).await;
    assert!(matches!(
        explained,
        GatewayError::Forbidden(ForbiddenReason::UserDisabled)
    ));
    assert_eq!(explained.status().as_u16(), 403);
    assert_eq!(explained.house_code(), "user_disabled");
}

#[tokio::test]
async fn a_disabled_user_who_is_also_suspended_is_reported_as_disabled() {
    let admin = admin_answering(Some(UserStatus {
        enabled: false,
        tenant_enabled: true,
        suspended: true,
    }));
    let explained = super::suspension_explains(&admin, &user(), reauth()).await;
    assert_eq!(explained.house_code(), "user_disabled");
}
