use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use ellmgate_gateway_api::common::Data;
use tracing::info;

use crate::auth_context::AuthContext;
use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::mcp_credentials::{
    McpCredentialKey, McpCredentialPurpose, McpCredentialStatus, McpPerUserCredentials, McpServerId,
};
use crate::ratelimit::RateLimiter;
use crate::routes::mcp::mcp_operation_principal;

pub const MCP_CREDENTIALS_PATH: &str = "/api/v1/mcp-credentials";

pub(crate) const MCP_OPERATION_CONNECTIONS: &str = "connections";
pub(crate) const MCP_OPERATION_DISCONNECT: &str = "disconnect";
pub(crate) const MCP_CONNECTIONS_BUDGET_PER_MINUTE: u32 = 60;
pub(crate) const MCP_DISCONNECT_BUDGET_PER_MINUTE: u32 = 12;

fn principal_key(authed: &AuthContext, raw_mcp_server_id: &str) -> Result<McpCredentialKey> {
    let mcp_server_id = McpServerId::parse(raw_mcp_server_id).map_err(|_| {
        GatewayError::BadRequest(BadRequestInfo::new("mcp server id is missing or malformed"))
    })?;
    Ok(McpCredentialKey::for_principal(
        authed,
        mcp_server_id,
        McpCredentialPurpose::default_purpose(),
    ))
}

pub(crate) async fn list_connections_for(
    vault: &dyn McpPerUserCredentials,
    authed: &AuthContext,
) -> Result<Vec<ellmgate_gateway_api::mcp::McpCredentialStatus>> {
    let connections = vault.list_for_user(authed.tenant(), authed.user()).await?;
    Ok(connections
        .iter()
        .map(McpCredentialStatus::to_wire)
        .collect())
}

pub(crate) async fn disconnect_for(
    vault: &dyn McpPerUserCredentials,
    authed: &AuthContext,
    raw_mcp_server_id: &str,
) -> Result<usize> {
    let key = principal_key(authed, raw_mcp_server_id)?;
    let revocation = vault.revoke(&key).await?;
    info!(
        event = "mcp_per_user_credential_revoked",
        mcp_server_id = key.mcp_server_id.as_str(),
        purpose = key.purpose.as_str(),
        credentials_revoked = revocation.credentials_revoked,
        "per-user mcp credential disconnected by its owner"
    );
    Ok(revocation.credentials_revoked)
}

pub async fn list_connections(
    authed: AuthContext,
    State(vault): State<Arc<dyn McpPerUserCredentials>>,
    State(rate_limiter): State<RateLimiter>,
) -> Result<Json<Data<Vec<ellmgate_gateway_api::mcp::McpCredentialStatus>>>> {
    rate_limiter
        .check_mcp_operation(
            authed.tenant(),
            &mcp_operation_principal(&authed),
            MCP_OPERATION_CONNECTIONS,
            MCP_CONNECTIONS_BUDGET_PER_MINUTE,
        )
        .await?;
    Ok(crate::routes::house_reply::data(
        list_connections_for(vault.as_ref(), &authed).await?,
    ))
}

pub async fn disconnect(
    authed: AuthContext,
    State(vault): State<Arc<dyn McpPerUserCredentials>>,
    State(rate_limiter): State<RateLimiter>,
    Path(mcp_server_id): Path<String>,
) -> Result<StatusCode> {
    rate_limiter
        .check_mcp_operation(
            authed.tenant(),
            &mcp_operation_principal(&authed),
            MCP_OPERATION_DISCONNECT,
            MCP_DISCONNECT_BUDGET_PER_MINUTE,
        )
        .await?;
    disconnect_for(vault.as_ref(), &authed, &mcp_server_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::AuthedUser;
    use crate::ids::{TenantId, UserId};
    use crate::mcp_credentials::{
        McpAudienceBinding, McpCredentialState, McpIssuer, McpResourceAudience, McpTokenType,
        StubCredentialOutcome, StubPerUserCredentials,
    };
    use axum::response::IntoResponse;
    use chrono::Utc;
    use secrecy::SecretString;

    const TOKEN: &str = "gho_liveaccesstokenmaterial";

    fn principal() -> AuthContext {
        AuthContext::oidc(AuthedUser::for_test(
            TenantId::new(uuid::Uuid::new_v4()),
            UserId::new(uuid::Uuid::new_v4()),
        ))
    }

    fn status(mcp_server_id: &str) -> McpCredentialStatus {
        let now = Utc::now();
        McpCredentialStatus {
            mcp_server_id: McpServerId::parse(mcp_server_id).expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("audience"),
            issuer: Some(McpIssuer::canonicalise("https://auth.example.com").expect("issuer")),
            audience_binding: McpAudienceBinding::GatewayOnly,
            state: McpCredentialState::Active,
            token_type: McpTokenType::Bearer,
            scope: Some("repo".to_string()),
            access_token_expires_at: None,
            refreshable: false,
            rotation_generation: 3,
            connected_at: now,
            updated_at: now,
            revoked_at: None,
        }
    }

    #[tokio::test]
    async fn the_listing_is_the_calling_principal_s_own_connections_and_carries_no_token() {
        let vault = StubPerUserCredentials::new();
        vault.set_statuses(vec![status("srv-jira"), status("srv-github")]);
        vault.set_outcome(
            "srv-jira",
            StubCredentialOutcome::Authorized(SecretString::from(TOKEN)),
        );

        let payload = list_connections_for(&vault, &principal())
            .await
            .expect("listing");
        assert_eq!(payload.len(), 2);

        let rendered = serde_json::to_string(&payload).expect("serialises");
        assert!(!rendered.contains(TOKEN), "{rendered}");
        assert!(rendered.contains("\"mcpServerId\":\"srv-jira\""));
        assert!(!rendered.contains("PathTemplate"), "{rendered}");
    }

    #[tokio::test]
    async fn disconnect_revokes_through_the_vault_rather_than_hiding_a_row() {
        let vault = StubPerUserCredentials::new();
        vault.set_statuses(vec![status("srv-jira")]);
        vault.set_outcome(
            "srv-jira",
            StubCredentialOutcome::Authorized(SecretString::from(TOKEN)),
        );
        let authed = principal();

        let revoked = disconnect_for(&vault, &authed, "srv-jira")
            .await
            .expect("disconnect");
        assert_eq!(revoked, 1);
        assert_eq!(vault.revoked_servers(), vec!["srv-jira".to_string()]);

        let after = list_connections_for(&vault, &authed)
            .await
            .expect("listing");
        assert!(
            after.is_empty(),
            "the row must be gone from the owner's listing as well"
        );
    }

    #[tokio::test]
    async fn disconnect_names_the_credential_by_the_authenticated_principal_not_by_the_path() {
        let vault = StubPerUserCredentials::new();
        let authed = principal();
        let key = principal_key(&authed, "srv-jira").expect("key");
        assert_eq!(key.tenant, authed.tenant());
        assert_eq!(key.user, authed.user());
        assert_eq!(key.purpose.as_str(), "mcp_access");

        disconnect_for(&vault, &authed, "srv-jira")
            .await
            .expect("disconnect");
        assert_eq!(vault.revoked_servers(), vec!["srv-jira".to_string()]);
    }

    #[tokio::test]
    async fn disconnecting_something_that_was_never_connected_is_not_an_error() {
        let vault = StubPerUserCredentials::new();
        let revoked = disconnect_for(&vault, &principal(), "srv-never")
            .await
            .expect("disconnect");
        assert_eq!(revoked, 0);
    }

    #[tokio::test]
    async fn a_malformed_mcp_server_id_is_a_400_and_never_reaches_the_vault() {
        let vault = StubPerUserCredentials::new();
        let authed = principal();
        for raw in [
            "",
            "   ",
            "srv jira",
            "srv\0jira",
            "srv\njira",
            &"a".repeat(257),
        ] {
            let error = disconnect_for(&vault, &authed, raw)
                .await
                .expect_err("malformed id must be refused");
            assert_eq!(
                error.into_response().status(),
                axum::http::StatusCode::BAD_REQUEST,
                "{raw:?} must be refused"
            );
        }
        assert!(vault.revoked_servers().is_empty());
    }

    #[tokio::test]
    async fn the_listing_is_an_array_of_connections_and_nothing_else() {
        let vault = StubPerUserCredentials::new();
        let payload = list_connections_for(&vault, &principal())
            .await
            .expect("listing");
        let wire =
            serde_json::to_value(crate::routes::house_reply::data(payload).0).expect("encode");
        assert_eq!(wire, serde_json::json!({ "data": [] }));
        assert!(MCP_CREDENTIALS_PATH.ends_with("/mcp-credentials"));
    }
}
