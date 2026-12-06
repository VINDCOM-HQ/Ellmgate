use axum::http::Method;
use gateway_core::bot_delegation::{BOT_AZP, Delegation, DelegationGrant};
use std::sync::Arc;
use uuid::Uuid;

use crate::auth::{AuthedUser, EllmgateClaims};
use crate::error::GatewayError;
use crate::extensions::BotDelegation;
use crate::ids::{TenantId, UserId};

pub const TEST_BOT_AUDIENCE: &str = "ellmgate-gateway-bot";
pub const TEST_BOT_HOST: Uuid = Uuid::from_u128(0x9b1c_2d3e_4f5a_4b6c_8d7e_0f1a_2b3c_4d5e);
pub const TEST_BOT_REPLICA: Uuid = Uuid::from_u128(0x1a2b_3c4d_5e6f_4a7b_8c9d_0e1f_2a3b_4c5d);
pub const TEST_BOT_ISSUED_AT: i64 = 1_800_000_000;

fn names(values: &[&str]) -> Vec<String> {
    values.iter().map(ToString::to_string).collect()
}

#[must_use]
pub fn grant(tools: &[&str], mcp_servers: &[&str]) -> DelegationGrant {
    DelegationGrant {
        bot_host_id: TEST_BOT_HOST,
        replica_id: TEST_BOT_REPLICA,
        key_thumbprint: [7; 32],
        epoch: 7,
        issued_at: TEST_BOT_ISSUED_AT,
        tools: names(tools),
        mcp_servers: names(mcp_servers),
    }
}

#[must_use]
pub fn delegation(tools: &[&str], mcp_servers: &[&str]) -> Option<Delegation> {
    Delegation::new(grant(tools, mcp_servers))
}

#[must_use]
pub fn client_claims(subject: Uuid, client_id: &str) -> Option<EllmgateClaims> {
    serde_json::from_value(serde_json::json!({
        "sub": subject.to_string(),
        "azp": client_id,
        "iat": TEST_BOT_ISSUED_AT,
        "exp": TEST_BOT_ISSUED_AT + 300,
    }))
    .ok()
}

#[must_use]
pub fn delegated_user(
    tenant: TenantId,
    user: UserId,
    delegation: Option<Delegation>,
) -> Option<AuthedUser> {
    let claims = client_claims(user.as_uuid(), BOT_AZP)?;
    Some(AuthedUser::from_resolved(
        &claims,
        tenant,
        user,
        delegation.map(Arc::new),
    ))
}

pub struct ListedRoutes {
    pub routes: &'static [(&'static str, &'static str)],
    pub tools: &'static [&'static str],
}

impl BotDelegation for ListedRoutes {
    fn audience(&self) -> &'static str {
        TEST_BOT_AUDIENCE
    }

    fn admit(&self, claims: &EllmgateClaims) -> Result<Delegation, GatewayError> {
        if claims.client_id() != Some(BOT_AZP) {
            return Err(GatewayError::Unauthenticated);
        }
        delegation(self.tools, &[]).ok_or(GatewayError::Unauthenticated)
    }

    fn admits_route(&self, method: &Method, route: &str, _delegation: &Delegation) -> bool {
        self.routes.iter().any(|(listed_method, listed_route)| {
            *listed_method == method.as_str() && *listed_route == route
        })
    }
}

pub const ADMIT_ANY_BOT: &dyn BotDelegation = &ListedRoutes {
    routes: &[],
    tools: &["recall"],
};
