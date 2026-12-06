use std::fmt;

use chrono::{DateTime, Utc};
use secrecy::{ExposeSecret, SecretString};
use serde::Serialize;
use thiserror::Error;

use crate::error::GatewayError;
use crate::ids::UserId;

use super::identity::{
    McpAudienceBinding, McpCredentialPurpose, McpIssuer, McpResourceAudience, McpServerId,
};

const REDACTED: &str = "<redacted>";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpTokenType {
    Bearer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("unsupported mcp token type")]
pub struct UnsupportedMcpTokenType;

impl McpTokenType {
    pub fn parse(raw: &str) -> Result<Self, UnsupportedMcpTokenType> {
        if raw.trim().eq_ignore_ascii_case("bearer") {
            Ok(Self::Bearer)
        } else {
            Err(UnsupportedMcpTokenType)
        }
    }

    #[must_use]
    pub const fn as_wire(self) -> &'static str {
        match self {
            Self::Bearer => "bearer",
        }
    }

    #[must_use]
    pub const fn authorization_scheme(self) -> &'static str {
        match self {
            Self::Bearer => "Bearer",
        }
    }
}

pub struct NewMcpCredential {
    pub audience: McpResourceAudience,
    pub issuer: Option<McpIssuer>,
    pub audience_binding: McpAudienceBinding,
    pub token_type: McpTokenType,
    pub access_token: SecretString,
    pub access_token_expires_at: Option<DateTime<Utc>>,
    pub refresh_token: Option<SecretString>,
    pub refresh_token_expires_at: Option<DateTime<Utc>>,
    pub scope: Option<String>,
}

impl fmt::Debug for NewMcpCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NewMcpCredential")
            .field("audience", &self.audience)
            .field("issuer", &self.issuer)
            .field("audience_binding", &self.audience_binding)
            .field("token_type", &self.token_type)
            .field("access_token", &REDACTED)
            .field("access_token_expires_at", &self.access_token_expires_at)
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| REDACTED),
            )
            .field("refresh_token_expires_at", &self.refresh_token_expires_at)
            .field("scope", &self.scope)
            .finish()
    }
}

pub struct McpAccessToken {
    token: SecretString,
    pub token_type: McpTokenType,
    pub audience: McpResourceAudience,
    pub expires_at: Option<DateTime<Utc>>,
    pub scope: Option<String>,
    pub rotation_generation: i64,
}

impl McpAccessToken {
    #[must_use]
    pub const fn new(
        token: SecretString,
        token_type: McpTokenType,
        audience: McpResourceAudience,
        expires_at: Option<DateTime<Utc>>,
        scope: Option<String>,
        rotation_generation: i64,
    ) -> Self {
        Self {
            token,
            token_type,
            audience,
            expires_at,
            scope,
            rotation_generation,
        }
    }

    #[must_use]
    pub fn expose(&self) -> &str {
        self.token.expose_secret()
    }

    #[must_use]
    pub fn authorization_header_value(&self) -> SecretString {
        SecretString::from(format!(
            "{} {}",
            self.token_type.authorization_scheme(),
            self.token.expose_secret()
        ))
    }
}

impl fmt::Debug for McpAccessToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpAccessToken")
            .field("token", &REDACTED)
            .field("token_type", &self.token_type)
            .field("audience", &self.audience)
            .field("expires_at", &self.expires_at)
            .field("scope", &self.scope)
            .field("rotation_generation", &self.rotation_generation)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpReauthenticationReason {
    NotConnected,
    Revoked,
    RefreshUnavailable,
    RefreshExpired,
    RefreshRejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpReauthentication {
    pub mcp_server_id: McpServerId,
    pub purpose: McpCredentialPurpose,
    pub audience: McpResourceAudience,
    pub reason: McpReauthenticationReason,
}

impl McpReauthentication {
    #[must_use]
    pub const fn to_gateway_error(&self) -> GatewayError {
        GatewayError::McpAuthorizationRequired
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialDenialReason {
    AudienceMismatch,
    CiphertextUnauthenticated,
    CorruptRecord,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCredentialDenial {
    pub mcp_server_id: McpServerId,
    pub purpose: McpCredentialPurpose,
    pub reason: McpCredentialDenialReason,
}

impl McpCredentialDenial {
    #[must_use]
    pub const fn to_gateway_error(&self) -> GatewayError {
        GatewayError::McpAuthorizationRequired
    }
}

#[derive(Debug)]
pub enum McpCredentialResolution {
    Authorized(McpAccessToken),
    ReauthenticationRequired(McpReauthentication),
    Denied(McpCredentialDenial),
}

impl McpCredentialResolution {
    #[must_use]
    pub const fn is_authorized(&self) -> bool {
        matches!(self, Self::Authorized(_))
    }

    #[must_use]
    pub const fn authorized(&self) -> Option<&McpAccessToken> {
        match self {
            Self::Authorized(token) => Some(token),
            _ => None,
        }
    }

    pub fn require_authorized(self) -> Result<McpAccessToken, GatewayError> {
        match self {
            Self::Authorized(token) => Ok(token),
            Self::ReauthenticationRequired(reauth) => Err(reauth.to_gateway_error()),
            Self::Denied(denial) => Err(denial.to_gateway_error()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialState {
    Active,
    ReauthenticationRequired,
    Revoked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpCredentialStatus {
    pub mcp_server_id: McpServerId,
    pub purpose: McpCredentialPurpose,
    pub audience: McpResourceAudience,
    pub issuer: Option<McpIssuer>,
    pub audience_binding: McpAudienceBinding,
    pub state: McpCredentialState,
    pub token_type: McpTokenType,
    pub scope: Option<String>,
    pub access_token_expires_at: Option<DateTime<Utc>>,
    pub refreshable: bool,
    pub rotation_generation: i64,
    pub connected_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

impl McpCredentialState {
    #[must_use]
    pub const fn to_wire(self) -> ellmgate_gateway_api::mcp::McpCredentialState {
        match self {
            Self::Active => ellmgate_gateway_api::mcp::McpCredentialState::Active,
            Self::ReauthenticationRequired => {
                ellmgate_gateway_api::mcp::McpCredentialState::ReauthenticationRequired
            }
            Self::Revoked => ellmgate_gateway_api::mcp::McpCredentialState::Revoked,
        }
    }
}

impl McpTokenType {
    #[must_use]
    pub const fn to_wire(self) -> ellmgate_gateway_api::mcp::McpTokenType {
        match self {
            Self::Bearer => ellmgate_gateway_api::mcp::McpTokenType::Bearer,
        }
    }
}

impl McpCredentialStatus {
    #[must_use]
    pub fn to_wire(&self) -> ellmgate_gateway_api::mcp::McpCredentialStatus {
        ellmgate_gateway_api::mcp::McpCredentialStatus {
            mcp_server_id: self.mcp_server_id.as_str().to_string(),
            purpose: self.purpose.as_str().to_string(),
            audience: self.audience.as_str().to_string(),
            issuer: self
                .issuer
                .as_ref()
                .map(|issuer| issuer.as_str().to_string()),
            audience_binding: self.audience_binding.to_wire(),
            state: self.state.to_wire(),
            token_type: self.token_type.to_wire(),
            scope: self.scope.clone(),
            access_token_expires_at: self.access_token_expires_at,
            refreshable: self.refreshable,
            rotation_generation: self.rotation_generation,
            connected_at: self.connected_at,
            updated_at: self.updated_at,
            revoked_at: self.revoked_at,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRevocation {
    pub credentials_revoked: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerCredentialPurge {
    pub credentials_purged: usize,
    pub principals_affected: usize,
}

#[derive(Clone)]
pub struct McpRevocableCredential {
    pub user: UserId,
    pub issuer: Option<McpIssuer>,
    pub access_token: Option<SecretString>,
    pub refresh_token: Option<SecretString>,
}

impl McpRevocableCredential {
    #[must_use]
    pub fn holds_material(&self) -> bool {
        self.access_token.is_some() || self.refresh_token.is_some()
    }
}

impl fmt::Debug for McpRevocableCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpRevocableCredential")
            .field("user", &self.user)
            .field("issuer", &self.issuer)
            .field(
                "access_token",
                &self.access_token.as_ref().map(|_| REDACTED),
            )
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| REDACTED),
            )
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_credentials::identity::McpCredentialPurpose;

    const TOKEN: &str = "gho_liveaccesstokenmaterial";

    fn token() -> McpAccessToken {
        McpAccessToken::new(
            SecretString::from(TOKEN),
            McpTokenType::Bearer,
            McpResourceAudience::canonicalise("https://mcp.example.com/mcp").expect("aud"),
            None,
            Some("repo".to_string()),
            3,
        )
    }

    #[test]
    fn access_token_debug_never_carries_token_material() {
        let rendered = format!("{:?}", token());
        assert!(
            !rendered.contains(TOKEN),
            "McpAccessToken Debug leaked token material: {rendered}"
        );
        assert!(rendered.contains(REDACTED));
    }

    #[test]
    fn revocable_credential_debug_never_carries_token_material() {
        let candidate = McpRevocableCredential {
            user: UserId::new(uuid::Uuid::nil()),
            issuer: Some(McpIssuer::canonicalise("https://auth.example.com").expect("issuer")),
            access_token: Some(SecretString::from(TOKEN)),
            refresh_token: Some(SecretString::from("rt_liverefreshmaterial")),
        };
        let rendered = format!("{candidate:?}");
        assert!(
            !rendered.contains(TOKEN) && !rendered.contains("rt_liverefreshmaterial"),
            "McpRevocableCredential Debug leaked token material: {rendered}"
        );
        assert!(rendered.contains(REDACTED));
    }

    #[test]
    fn a_revocable_credential_with_no_slots_holds_no_material() {
        let empty = McpRevocableCredential {
            user: UserId::new(uuid::Uuid::nil()),
            issuer: None,
            access_token: None,
            refresh_token: None,
        };
        assert!(!empty.holds_material());
        assert!(
            McpRevocableCredential {
                refresh_token: Some(SecretString::from("rt")),
                ..empty.clone()
            }
            .holds_material()
        );
        assert!(
            McpRevocableCredential {
                access_token: Some(SecretString::from("at")),
                ..empty
            }
            .holds_material()
        );
    }

    #[test]
    fn resolution_debug_never_carries_token_material() {
        let rendered = format!("{:?}", McpCredentialResolution::Authorized(token()));
        assert!(
            !rendered.contains(TOKEN),
            "McpCredentialResolution Debug leaked token material: {rendered}"
        );
    }

    #[test]
    fn new_credential_debug_never_carries_token_material() {
        let candidate = NewMcpCredential {
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            issuer: None,
            audience_binding: McpAudienceBinding::GatewayOnly,
            token_type: McpTokenType::Bearer,
            access_token: SecretString::from(TOKEN),
            access_token_expires_at: None,
            refresh_token: Some(SecretString::from("rt_liverefreshmaterial")),
            refresh_token_expires_at: None,
            scope: None,
        };
        let rendered = format!("{candidate:?}");
        assert!(!rendered.contains(TOKEN), "leaked access token: {rendered}");
        assert!(
            !rendered.contains("rt_liverefreshmaterial"),
            "leaked refresh token: {rendered}"
        );
    }

    #[test]
    fn status_serialisation_carries_no_token_material() {
        let status = McpCredentialStatus {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            issuer: McpIssuer::canonicalise("https://auth.example.com").ok(),
            audience_binding: McpAudienceBinding::ProviderAsserted,
            state: McpCredentialState::Active,
            token_type: McpTokenType::Bearer,
            scope: Some("repo".to_string()),
            access_token_expires_at: None,
            refreshable: true,
            rotation_generation: 2,
            connected_at: Utc::now(),
            updated_at: Utc::now(),
            revoked_at: None,
        };
        let json = serde_json::to_string(&status.to_wire()).expect("json");
        assert!(
            !json.contains(TOKEN),
            "status leaked token material: {json}"
        );
        assert!(json.contains("\"mcpServerId\":\"github\""));
        assert!(json.contains("\"state\":\"active\""));
    }

    #[test]
    fn authorization_header_uses_the_declared_scheme() {
        let header = token().authorization_header_value();
        assert_eq!(header.expose_secret(), format!("Bearer {TOKEN}"));
    }

    #[test]
    fn token_type_parsing_is_case_insensitive_and_rejects_everything_else() {
        assert_eq!(McpTokenType::parse("Bearer"), Ok(McpTokenType::Bearer));
        assert_eq!(McpTokenType::parse("bearer"), Ok(McpTokenType::Bearer));
        assert_eq!(McpTokenType::parse(" BEARER "), Ok(McpTokenType::Bearer));
        assert!(McpTokenType::parse("mac").is_err());
        assert!(McpTokenType::parse("dpop").is_err());
        assert!(McpTokenType::parse("").is_err());
    }

    #[test]
    fn reauthentication_and_denial_both_map_to_a_transport_level_403() {
        let reauth = McpReauthentication {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            reason: McpReauthenticationReason::RefreshUnavailable,
        };
        let denial = McpCredentialDenial {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            reason: McpCredentialDenialReason::AudienceMismatch,
        };
        for error in [reauth.to_gateway_error(), denial.to_gateway_error()] {
            assert_eq!(error.status(), axum::http::StatusCode::FORBIDDEN);
            assert_eq!(
                error.ellmgate_error_code(),
                Some("mcp_authorization_required")
            );
        }
    }
}

#[cfg(test)]
mod contract {
    use std::collections::BTreeSet;

    use super::*;
    use crate::mcp_credentials::identity::{McpAudienceBinding, McpCredentialPurpose, McpServerId};

    const CONTRACT: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sdk/contract/mcp-user-credentials.contract.json"
    ));

    const ALL_STATES: [McpCredentialState; 3] = [
        McpCredentialState::Active,
        McpCredentialState::ReauthenticationRequired,
        McpCredentialState::Revoked,
    ];

    const ALL_REAUTH_REASONS: [McpReauthenticationReason; 5] = [
        McpReauthenticationReason::NotConnected,
        McpReauthenticationReason::Revoked,
        McpReauthenticationReason::RefreshUnavailable,
        McpReauthenticationReason::RefreshExpired,
        McpReauthenticationReason::RefreshRejected,
    ];

    const ALL_DENIAL_REASONS: [McpCredentialDenialReason; 3] = [
        McpCredentialDenialReason::AudienceMismatch,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        McpCredentialDenialReason::CorruptRecord,
    ];

    const ALL_TOKEN_TYPES: [McpTokenType; 1] = [McpTokenType::Bearer];

    const ALL_AUDIENCE_BINDINGS: [McpAudienceBinding; 2] = [
        McpAudienceBinding::ProviderAsserted,
        McpAudienceBinding::GatewayOnly,
    ];

    fn state_wire(state: McpCredentialState) -> &'static str {
        match state {
            McpCredentialState::Active => "active",
            McpCredentialState::ReauthenticationRequired => "reauthentication_required",
            McpCredentialState::Revoked => "revoked",
        }
    }

    fn reauth_wire(reason: McpReauthenticationReason) -> &'static str {
        match reason {
            McpReauthenticationReason::NotConnected => "not_connected",
            McpReauthenticationReason::Revoked => "revoked",
            McpReauthenticationReason::RefreshUnavailable => "refresh_unavailable",
            McpReauthenticationReason::RefreshExpired => "refresh_expired",
            McpReauthenticationReason::RefreshRejected => "refresh_rejected",
        }
    }

    fn denial_wire(reason: McpCredentialDenialReason) -> &'static str {
        match reason {
            McpCredentialDenialReason::AudienceMismatch => "audience_mismatch",
            McpCredentialDenialReason::CiphertextUnauthenticated => "ciphertext_unauthenticated",
            McpCredentialDenialReason::CorruptRecord => "corrupt_record",
        }
    }

    fn fixture() -> serde_json::Value {
        serde_json::from_str(CONTRACT).expect("contract fixture parses")
    }

    fn fixture_fields(shape: &str) -> BTreeSet<String> {
        fixture()["shapes"][shape]["fields"]
            .as_array()
            .unwrap_or_else(|| panic!("fixture declares shapes.{shape}.fields"))
            .iter()
            .map(|value| value.as_str().expect("field name").to_string())
            .collect()
    }

    fn fixture_enum(name: &str) -> BTreeSet<String> {
        fixture()["enums"][name]["values"]
            .as_array()
            .unwrap_or_else(|| panic!("fixture declares enums.{name}.values"))
            .iter()
            .map(|value| value.as_str().expect("enum value").to_string())
            .collect()
    }

    fn serialised_keys<T: Serialize>(value: &T) -> BTreeSet<String> {
        serde_json::to_value(value)
            .expect("serialises")
            .as_object()
            .expect("serialises to an object")
            .keys()
            .cloned()
            .collect()
    }

    fn sample_status() -> McpCredentialStatus {
        McpCredentialStatus {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            issuer: None,
            audience_binding: McpAudienceBinding::GatewayOnly,
            state: McpCredentialState::Active,
            token_type: McpTokenType::Bearer,
            scope: None,
            access_token_expires_at: None,
            refreshable: false,
            rotation_generation: 0,
            connected_at: Utc::now(),
            updated_at: Utc::now(),
            revoked_at: None,
        }
    }

    #[test]
    fn contract_fixture_matches_the_serialised_shapes() {
        assert_eq!(
            serialised_keys(&sample_status().to_wire()),
            fixture_fields("McpCredentialStatus"),
            "the credential status wire shape drifted from packages/sdk/contract/\
             mcp-user-credentials.contract.json"
        );

        let reauth = McpReauthentication {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            reason: McpReauthenticationReason::NotConnected,
        };
        assert_eq!(
            serialised_keys(&reauth),
            fixture_fields("McpReauthentication")
        );

        let denial = McpCredentialDenial {
            mcp_server_id: McpServerId::parse("github").expect("id"),
            purpose: McpCredentialPurpose::default_purpose(),
            reason: McpCredentialDenialReason::AudienceMismatch,
        };
        assert_eq!(
            serialised_keys(&denial),
            fixture_fields("McpCredentialDenial")
        );

        assert_eq!(
            serialised_keys(&McpRevocation {
                credentials_revoked: 0
            }),
            fixture_fields("McpRevocation")
        );
    }

    #[test]
    fn contract_fixture_matches_the_enum_vocabulary() {
        let states: BTreeSet<String> = ALL_STATES
            .iter()
            .map(|state| state_wire(*state).to_string())
            .collect();
        assert_eq!(states, fixture_enum("McpCredentialState"));

        let reasons: BTreeSet<String> = ALL_REAUTH_REASONS
            .iter()
            .map(|reason| reauth_wire(*reason).to_string())
            .collect();
        assert_eq!(reasons, fixture_enum("McpReauthenticationReason"));

        let denials: BTreeSet<String> = ALL_DENIAL_REASONS
            .iter()
            .map(|reason| denial_wire(*reason).to_string())
            .collect();
        assert_eq!(denials, fixture_enum("McpCredentialDenialReason"));

        let bindings: BTreeSet<String> = ALL_AUDIENCE_BINDINGS
            .iter()
            .map(|binding| binding.as_wire().to_string())
            .collect();
        assert_eq!(bindings, fixture_enum("McpAudienceBinding"));

        let token_types: BTreeSet<String> = ALL_TOKEN_TYPES
            .iter()
            .map(|token_type| token_type.as_wire().to_string())
            .collect();
        assert_eq!(token_types, fixture_enum("McpTokenType"));
    }

    #[test]
    fn serde_renaming_agrees_with_the_hand_written_wire_names() {
        for state in ALL_STATES {
            assert_eq!(
                serde_json::to_value(state).expect("json"),
                serde_json::Value::String(state_wire(state).to_string())
            );
        }
        for reason in ALL_REAUTH_REASONS {
            assert_eq!(
                serde_json::to_value(reason).expect("json"),
                serde_json::Value::String(reauth_wire(reason).to_string())
            );
        }
        for reason in ALL_DENIAL_REASONS {
            assert_eq!(
                serde_json::to_value(reason).expect("json"),
                serde_json::Value::String(denial_wire(reason).to_string())
            );
        }
        for binding in ALL_AUDIENCE_BINDINGS {
            assert_eq!(
                serde_json::to_value(binding).expect("json"),
                serde_json::Value::String(binding.as_wire().to_string())
            );
        }
    }

    #[test]
    fn contract_transport_codes_match_the_gateway_error_taxonomy() {
        let transport = &fixture()["transport"];
        let authorization_required = GatewayError::McpAuthorizationRequired;
        assert_eq!(
            u64::from(authorization_required.status().as_u16()),
            transport["status"].as_u64().expect("status")
        );
        assert_eq!(
            authorization_required.ellmgate_error_code(),
            transport["code"].as_str()
        );
        assert_eq!(transport["header"].as_str(), Some("x-ellmgate-error-code"));

        let unavailable = GatewayError::McpServerUnavailable;
        assert_eq!(
            u64::from(unavailable.status().as_u16()),
            transport["unavailable"]["status"].as_u64().expect("status")
        );
        assert_eq!(
            unavailable.ellmgate_error_code(),
            transport["unavailable"]["code"].as_str()
        );
    }
}
