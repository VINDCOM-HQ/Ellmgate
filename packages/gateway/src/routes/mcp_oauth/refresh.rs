use std::sync::Arc;

use async_trait::async_trait;
use secrecy::ExposeSecret;
use tracing::warn;

use crate::mcp_credentials::{
    McpAudienceBinding, McpIssuer, McpRefreshError, McpRefreshOutcome, McpRefreshRequest,
    McpTokenRefresher, McpTokenType, NewMcpCredential,
};

use super::canonical_server_name;
use super::client::{
    ClientIdentity, ClientIdentityRequest, McpOauthClientConfig, McpOauthClientDirectory,
    resolve_client_identity,
};
use super::discovery::{self, canonical_identifier};
use super::egress::EgressGuard;
use super::token::{
    self, AudienceVerdict, PresentedGrant, RefusedExchange, TokenExchange, TokenRefusal,
    TokenResponse, validate_token_audience,
};

pub struct BrokeredMcpTokenRefresher {
    http: reqwest::Client,
    egress: EgressGuard,
    directory: Arc<dyn McpOauthClientDirectory>,
}

impl BrokeredMcpTokenRefresher {
    #[must_use]
    pub fn new(
        http: reqwest::Client,
        egress: EgressGuard,
        directory: Arc<dyn McpOauthClientDirectory>,
    ) -> Self {
        Self {
            http,
            egress,
            directory,
        }
    }

    async fn client_for(
        &self,
        request: &McpRefreshRequest,
    ) -> Result<McpOauthClientConfig, McpRefreshError> {
        let server_name =
            canonical_server_name(&request.server_name).ok_or(McpRefreshError::Unconfigured)?;
        let config = self
            .directory
            .client_for_server(request.tenant, &server_name)
            .await
            .map_err(|_| McpRefreshError::Unavailable)?
            .filter(|config| config.enabled)
            .ok_or(McpRefreshError::Unconfigured)?;

        if canonical_identifier(&config.server_url).as_deref() != Some(request.audience.as_str()) {
            warn!(
                event = "mcp_credential_refresh_resource_drift",
                mcp_server_id = request.mcp_server_id.as_str(),
                purpose = request.purpose.as_str(),
                "configured mcp server url no longer names the resource this credential is bound \
                 to; nothing was presented"
            );
            return Err(McpRefreshError::Unconfigured);
        }

        Ok(config)
    }

    async fn present_refresh_grant(
        &self,
        token_endpoint: &str,
        identity: &ClientIdentity,
        request: &McpRefreshRequest,
    ) -> Result<TokenResponse, RefusedExchange> {
        let resource = request.audience.as_str();
        token::exchange_reporting_grant(
            &self.http,
            &self.egress,
            TokenExchange {
                token_endpoint,
                form: token::refresh_request_form(
                    request.refresh_token.expose_secret(),
                    resource,
                    &granted_scopes(request.scope.as_deref()),
                ),
                client_id: &identity.client_id,
                client_secret: identity.client_secret.as_ref(),
                token_endpoint_auth_method: &identity.token_endpoint_auth_method,
                resource,
            },
        )
        .await
    }
}

#[async_trait]
impl McpTokenRefresher for BrokeredMcpTokenRefresher {
    async fn refresh(
        &self,
        request: McpRefreshRequest,
    ) -> Result<McpRefreshOutcome, McpRefreshError> {
        let config = self.client_for(&request).await?;
        if !names_bound_issuer(&config.issuer, &request) {
            return Ok(issuer_drift(&request));
        }

        let resolved =
            discovery::resolve(&self.http, &self.egress, &config.server_url, &config.issuer)
                .await
                .map_err(|_| McpRefreshError::Unavailable)?;
        if !names_bound_issuer(&resolved.metadata.issuer, &request) {
            return Ok(issuer_drift(&request));
        }

        let identity = resolve_client_identity(
            &self.http,
            &self.egress,
            ClientIdentityRequest {
                tenant: request.tenant,
                config: &config,
                registration_endpoint: resolved.metadata.registration_endpoint.as_deref(),
                cimd_supported: resolved.metadata.cimd_supported,
            },
        )
        .await
        .map_err(|_| McpRefreshError::Unconfigured)?;

        let exchanged = self
            .present_refresh_grant(&resolved.metadata.token_endpoint, &identity, &request)
            .await;

        let exchanged = match exchanged {
            Ok(response) => response,
            Err(refused) => return refusal_outcome(refused, &request),
        };

        rotated_credential(exchanged, request)
    }
}

fn names_bound_issuer(candidate: &str, request: &McpRefreshRequest) -> bool {
    McpIssuer::canonicalise(candidate).is_ok_and(|issuer| issuer == request.issuer)
}

fn issuer_drift(request: &McpRefreshRequest) -> McpRefreshOutcome {
    warn!(
        event = "mcp_credential_refresh_issuer_drift",
        mcp_server_id = request.mcp_server_id.as_str(),
        purpose = request.purpose.as_str(),
        "the authorisation server configured for this mcp server is not the one that issued the          stored refresh grant; nothing was presented and the principal must authorise again"
    );
    McpRefreshOutcome::PermanentlyRejected
}

fn granted_scopes(scope: Option<&str>) -> Vec<String> {
    scope
        .unwrap_or_default()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

fn refusal_outcome(
    refused: RefusedExchange,
    request: &McpRefreshRequest,
) -> Result<McpRefreshOutcome, McpRefreshError> {
    if refused.presented_grant == PresentedGrant::Dead {
        warn!(
            event = "mcp_credential_refresh_grant_dead",
            mcp_server_id = request.mcp_server_id.as_str(),
            purpose = request.purpose.as_str(),
            "authorisation server named the stored grant itself as no longer valid; the \
             principal must authorise again"
        );
        return Ok(McpRefreshOutcome::PermanentlyRejected);
    }
    Err(match refused.refusal {
        TokenRefusal::ProviderRejected => McpRefreshError::Rejected,
        TokenRefusal::EgressRefused | TokenRefusal::Refused => McpRefreshError::Unavailable,
        TokenRefusal::ClientAuthUnusable => McpRefreshError::Unconfigured,
        TokenRefusal::Unreadable
        | TokenRefusal::NoAccessToken
        | TokenRefusal::ResourceEchoMismatch => McpRefreshError::Malformed,
    })
}

fn rotated_credential(
    exchanged: TokenResponse,
    request: McpRefreshRequest,
) -> Result<McpRefreshOutcome, McpRefreshError> {
    let audience_binding = match validate_token_audience(
        exchanged.access_token.expose_secret(),
        request.audience.as_str(),
    ) {
        Ok(AudienceVerdict::Bound) => McpAudienceBinding::ProviderAsserted,
        Ok(AudienceVerdict::Unverifiable) => McpAudienceBinding::GatewayOnly,
        Err(_) => {
            warn!(
                event = "mcp_credential_refresh_audience_rejected",
                mcp_server_id = request.mcp_server_id.as_str(),
                purpose = request.purpose.as_str(),
                "refreshed credential is bound to a different resource and was discarded"
            );
            return Err(McpRefreshError::Malformed);
        }
    };

    let token_type =
        McpTokenType::parse(&exchanged.token_type).map_err(|_| McpRefreshError::Malformed)?;

    let (refresh_token, refresh_token_expires_at) = match exchanged.refresh_token {
        Some(rotated) => (rotated, exchanged.refresh_expires_at),
        None => (request.refresh_token, request.refresh_token_expires_at),
    };

    Ok(McpRefreshOutcome::Rotated(NewMcpCredential {
        audience: request.audience,
        issuer: Some(request.issuer),
        audience_binding,
        token_type,
        access_token: exchanged.access_token,
        access_token_expires_at: exchanged.expires_at,
        refresh_token: Some(refresh_token),
        refresh_token_expires_at,
        scope: exchanged.scope.or(request.scope),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_granted_scope_reaches_the_form_as_separate_values() {
        assert_eq!(
            granted_scopes(Some("repo  read:user\tgist")),
            vec![
                "repo".to_string(),
                "read:user".to_string(),
                "gist".to_string()
            ]
        );
    }

    #[test]
    fn a_credential_with_no_recorded_scope_asks_for_none() {
        assert!(granted_scopes(None).is_empty());
        assert!(granted_scopes(Some("   ")).is_empty());
    }
}
