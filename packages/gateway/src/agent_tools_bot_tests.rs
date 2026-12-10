use super::managed_tools;
use crate::auth_context::AuthContext;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn bot_context() -> AuthContext {
    let delegation = crate::test_support::delegation::delegation(
        &["remember", "recall", "session_search"],
        &["docs"],
    )
    .unwrap_or_else(|| panic!("delegation fixture"));
    AuthContext::oidc(
        crate::test_support::delegation::delegated_user(
            TenantId::new(uuid::Uuid::nil()),
            UserId::new(uuid::Uuid::nil()),
            Some(delegation),
        )
        .unwrap_or_else(|| panic!("delegated user fixture")),
    )
}

#[tokio::test]
async fn a_bot_turn_never_loads_managed_server_side_tools() {
    let admin = FakeAdmin::default();
    assert!(
        managed_tools(&admin, &bot_context(), "build")
            .await
            .tools
            .is_empty()
    );
}
