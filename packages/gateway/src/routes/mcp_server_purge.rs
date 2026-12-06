use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use secrecy::SecretString;
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::ids::TenantId;
use crate::mcp_credentials::{
    McpIssuer, McpPerUserCredentials, McpRevocableCredential, McpServerId,
};
use crate::routes::admin::require_service_token;
use crate::routes::mcp_oauth::client::McpOauthClientConfig;
use crate::routes::mcp_oauth::revocation::{
    TOKEN_TYPE_HINT_ACCESS, TOKEN_TYPE_HINT_REFRESH, TokenRevocation, revoke,
};
use crate::routes::mcp_oauth::{McpOauthBroker, canonical_server_name, discovery};
use crate::state::{ConsoleToGatewayToken, DeploymentTenant};

const MAX_ACTOR_LEN: usize = 256;
const DEFAULT_ACTOR: &str = "admin-console";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpstreamRevocationReason {
    NoStoredCredentials,
    ServerNameAbsent,
    ClientUnavailable,
    DiscoveryRefused,
    NoRevocationEndpoint,
}

impl UpstreamRevocationReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NoStoredCredentials => "no_stored_credentials",
            Self::ServerNameAbsent => "server_name_absent",
            Self::ClientUnavailable => "client_unavailable",
            Self::DiscoveryRefused => "discovery_refused",
            Self::NoRevocationEndpoint => "no_revocation_endpoint",
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PurgeServerCredentialsBody {
    #[serde(default)]
    pub server_name: Option<String>,
    #[serde(default)]
    pub actor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpstreamRevocationOutcome {
    Succeeded,
    Failed,
    NotAttempted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamRevocationReport {
    pub outcome: UpstreamRevocationOutcome,
    pub reason: Option<UpstreamRevocationReason>,
    pub tokens_revoked: usize,
    pub tokens_failed: usize,
}

impl UpstreamRevocationReport {
    fn not_attempted(reason: UpstreamRevocationReason) -> Self {
        Self {
            outcome: UpstreamRevocationOutcome::NotAttempted,
            reason: Some(reason),
            tokens_revoked: 0,
            tokens_failed: 0,
        }
    }

    fn counted(tokens_revoked: usize, tokens_failed: usize) -> Self {
        Self {
            outcome: if tokens_failed == 0 {
                UpstreamRevocationOutcome::Succeeded
            } else {
                UpstreamRevocationOutcome::Failed
            },
            reason: None,
            tokens_revoked,
            tokens_failed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeServerCredentialsPayload {
    pub mcp_server_id: McpServerId,
    pub credentials_purged: usize,
    pub principals_affected: usize,
    pub upstream_revocation: UpstreamRevocationReport,
}

fn requested_actor(raw: Option<String>) -> Result<String> {
    match raw {
        Some(candidate) if candidate.len() > MAX_ACTOR_LEN => Err(GatewayError::BadRequest(
            BadRequestInfo::with_param("actor too long", "actor"),
        )),
        Some(candidate) if !candidate.trim().is_empty() => Ok(candidate.trim().to_string()),
        _ => Ok(DEFAULT_ACTOR.to_string()),
    }
}

fn requested_server_name(raw: Option<String>) -> Result<Option<String>> {
    match raw {
        None => Ok(None),
        Some(candidate) => canonical_server_name(&candidate).map(Some).ok_or_else(|| {
            GatewayError::BadRequest(BadRequestInfo::with_param(
                "server name is malformed",
                "serverName",
            ))
        }),
    }
}

fn requested_server_id(raw: &str) -> Result<McpServerId> {
    McpServerId::parse(raw).map_err(|_| {
        GatewayError::BadRequest(BadRequestInfo::with_param(
            "mcp server id is missing or malformed",
            "mcpServerId",
        ))
    })
}

async fn revoke_upstream(
    broker: &McpOauthBroker,
    tenant: TenantId,
    server_name: Option<&str>,
    credentials: &[McpRevocableCredential],
) -> UpstreamRevocationReport {
    if credentials.is_empty() {
        return UpstreamRevocationReport::not_attempted(
            UpstreamRevocationReason::NoStoredCredentials,
        );
    }
    let Some(server_name) = server_name else {
        return UpstreamRevocationReport::not_attempted(UpstreamRevocationReason::ServerNameAbsent);
    };
    let Ok(Some(config)) = broker
        .directory
        .client_for_server(tenant, server_name)
        .await
    else {
        return UpstreamRevocationReport::not_attempted(
            UpstreamRevocationReason::ClientUnavailable,
        );
    };
    let Ok(resolved) = discovery::resolve(
        &broker.http,
        &broker.egress,
        &config.server_url,
        &config.issuer,
    )
    .await
    else {
        return UpstreamRevocationReport::not_attempted(UpstreamRevocationReason::DiscoveryRefused);
    };
    let Some(revocation_endpoint) = resolved.metadata.revocation_endpoint.as_deref() else {
        return UpstreamRevocationReport::not_attempted(
            UpstreamRevocationReason::NoRevocationEndpoint,
        );
    };

    let discovered_issuer = McpIssuer::canonicalise(&resolved.metadata.issuer).ok();
    let mut revoked = 0usize;
    let mut failed = 0usize;
    for credential in credentials {
        if credential.issuer.is_none() || credential.issuer != discovered_issuer {
            warn!(
                event = "mcp_server_purge_issuer_drift",
                "a stored credential was issued by an authorisation server other than the one                  configured now; its tokens were not presented for revocation"
            );
            failed += held_token_count(credential);
            continue;
        }
        for (token, hint) in [
            (credential.refresh_token.as_ref(), TOKEN_TYPE_HINT_REFRESH),
            (credential.access_token.as_ref(), TOKEN_TYPE_HINT_ACCESS),
        ] {
            let Some(token) = token else { continue };
            match revoke_one(broker, &config, revocation_endpoint, token, hint).await {
                Ok(()) => revoked += 1,
                Err(()) => failed += 1,
            }
        }
    }
    UpstreamRevocationReport::counted(revoked, failed)
}

fn held_token_count(credential: &McpRevocableCredential) -> usize {
    usize::from(credential.access_token.is_some()) + usize::from(credential.refresh_token.is_some())
}

async fn revoke_one(
    broker: &McpOauthBroker,
    config: &McpOauthClientConfig,
    revocation_endpoint: &str,
    token: &SecretString,
    token_type_hint: &'static str,
) -> std::result::Result<(), ()> {
    revoke(
        &broker.http,
        &broker.egress,
        TokenRevocation {
            revocation_endpoint,
            token,
            token_type_hint,
            client_id: &config.client_id,
            client_secret: config.client_secret.as_ref(),
            token_endpoint_auth_method: &config.token_endpoint_auth_method,
        },
    )
    .await
    .map_err(|_| ())
}

pub(crate) async fn purge_server_credentials_for(
    vault: &dyn McpPerUserCredentials,
    broker: &McpOauthBroker,
    tenant: TenantId,
    mcp_server_id: &McpServerId,
    server_name: Option<&str>,
    actor: &str,
) -> Result<PurgeServerCredentialsPayload> {
    let revocable = vault.revocable_for_server(tenant, mcp_server_id).await?;
    let upstream_revocation = revoke_upstream(broker, tenant, server_name, &revocable).await;
    drop(revocable);

    let purge = vault.purge_server(tenant, mcp_server_id).await?;

    warn!(
        audit = true,
        severity = "HIGH",
        event = "mcp_server_credentials_purged",
        tenant = %tenant,
        mcp_server_id = mcp_server_id.as_str(),
        credentials_purged = purge.credentials_purged,
        principals_affected = purge.principals_affected,
        upstream_revocation = ?upstream_revocation.outcome,
        upstream_revocation_reason = upstream_revocation
            .reason
            .map_or("none", UpstreamRevocationReason::as_str),
        upstream_tokens_revoked = upstream_revocation.tokens_revoked,
        upstream_tokens_failed = upstream_revocation.tokens_failed,
        actor = %actor,
        ts = %chrono::Utc::now().to_rfc3339(),
        "per-user mcp credentials purged for a deleted mcp server"
    );

    Ok(PurgeServerCredentialsPayload {
        mcp_server_id: mcp_server_id.clone(),
        credentials_purged: purge.credentials_purged,
        principals_affected: purge.principals_affected,
        upstream_revocation,
    })
}

pub async fn purge_server_credentials(
    State(service_token): State<ConsoleToGatewayToken>,
    State(DeploymentTenant(tenant)): State<DeploymentTenant>,
    State(vault): State<Arc<dyn McpPerUserCredentials>>,
    State(broker): State<Arc<McpOauthBroker>>,
    headers: HeaderMap,
    Path(mcp_server_id): Path<String>,
    body: Option<Json<PurgeServerCredentialsBody>>,
) -> Result<impl IntoResponse> {
    require_service_token(&headers, &service_token)?;

    let mcp_server_id = requested_server_id(&mcp_server_id)?;
    let Json(body) = body.unwrap_or_default();
    let server_name = requested_server_name(body.server_name)?;
    let actor = requested_actor(body.actor)?;

    Ok(Json(crate::admin::DataEnvelope {
        data: purge_server_credentials_for(
            vault.as_ref(),
            broker.as_ref(),
            tenant,
            &mcp_server_id,
            server_name.as_deref(),
            &actor,
        )
        .await?,
    }))
}

#[cfg(test)]
#[path = "mcp_server_purge_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mcp_server_purge_reason_tests.rs"]
mod reason_tests;
