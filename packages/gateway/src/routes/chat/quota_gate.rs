use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};

pub(crate) async fn enforce_quota(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model: &str,
) -> Result<()> {
    let quota = admin.check_quota(authed, model).await?;
    if quota.allowed {
        return Ok(());
    }
    Err(GatewayError::Forbidden(quota.refusal()))
}

pub(crate) async fn enforce_quota_mid_turn(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model: &str,
) -> Result<()> {
    enforce_quota(admin, authed, model).await
}

#[cfg(test)]
#[path = "quota_gate_tests.rs"]
mod tests;
