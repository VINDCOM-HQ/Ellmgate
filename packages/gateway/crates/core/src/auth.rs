use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Deserialize;
use thiserror::Error;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};

pub const ENV_OIDC_CLAIM_USER_ID: &str = "GATEWAY_OIDC_CLAIM_USER_ID";
pub const ENV_OIDC_CLAIM_TENANT_ID: &str = "GATEWAY_OIDC_CLAIM_TENANT_ID";
pub const ENV_OIDC_TENANT_DIRECTORY_ID: &str = "GATEWAY_OIDC_TENANT_DIRECTORY_ID";

pub const DEFAULT_TENANT_ID_CLAIM: &str = "tid";

pub const CREDENTIAL_VERSION_CLAIM: &str = "cv";

const MAX_SAFE_CREDENTIAL_VERSION: u64 = (1 << 53) - 1;

pub const MUTABLE_IDENTITY_CLAIMS: &[&str] = &[
    "email",
    "emails",
    "email_verified",
    "preferred_username",
    "upn",
    "unique_name",
    "name",
    "given_name",
    "family_name",
    "middle_name",
    "nickname",
    "phone_number",
    "phone_number_verified",
    "picture",
    "profile",
    "website",
    "address",
    "locale",
    "zoneinfo",
];

#[derive(Debug, Error, PartialEq, Eq)]
pub enum IdentityClaimConfigError {
    #[error("{setting} must name a claim, but the configured value is blank")]
    EmptyClaimName { setting: &'static str },

    #[error(
        "{setting}={claim} names a claim the user can change at the IdP. Identity input must be immutable. Use a subject claim such as `sub` or `oid`."
    )]
    MutableClaim {
        setting: &'static str,
        claim: String,
    },

    #[error(
        "{ENV_OIDC_TENANT_DIRECTORY_ID} must be a UUID; the gateway tenant identifier is a UUID"
    )]
    TenantDirectoryIdNotUuid,
}

#[derive(Debug, Clone)]
pub struct IdentityClaimConfig {
    user_id_claim: Option<Arc<str>>,
    tenant_id_claim: Arc<str>,
    tenant_directory_id: Option<Uuid>,
    issuer: Option<Arc<str>>,
}

impl Default for IdentityClaimConfig {
    fn default() -> Self {
        Self {
            user_id_claim: None,
            tenant_id_claim: Arc::from(DEFAULT_TENANT_ID_CLAIM),
            tenant_directory_id: None,
            issuer: None,
        }
    }
}

impl IdentityClaimConfig {
    pub fn new(
        user_id_claim: Option<&str>,
        tenant_id_claim: Option<&str>,
        tenant_directory_id: Option<&str>,
        issuer: Option<&str>,
    ) -> Result<Self, IdentityClaimConfigError> {
        let user_id_claim = validated_claim_name(ENV_OIDC_CLAIM_USER_ID, user_id_claim)?;
        let tenant_id_claim = validated_claim_name(ENV_OIDC_CLAIM_TENANT_ID, tenant_id_claim)?
            .unwrap_or_else(|| Arc::from(DEFAULT_TENANT_ID_CLAIM));
        let tenant_directory_id = match non_blank(tenant_directory_id) {
            Some(raw) => Some(
                Uuid::parse_str(raw)
                    .map_err(|_| IdentityClaimConfigError::TenantDirectoryIdNotUuid)?,
            ),
            None => None,
        };
        Ok(Self {
            user_id_claim,
            tenant_id_claim,
            tenant_directory_id,
            issuer: None,
        }
        .with_issuer(issuer))
    }

    #[must_use]
    pub fn with_issuer(self, issuer: Option<&str>) -> Self {
        let issuer: Option<Arc<str>> = non_blank(issuer).map(Arc::from);
        Self { issuer, ..self }
    }

    #[must_use]
    pub fn user_id_claim(&self) -> Option<&str> {
        self.user_id_claim.as_deref()
    }

    #[must_use]
    pub fn tenant_id_claim(&self) -> &str {
        &self.tenant_id_claim
    }

    #[must_use]
    pub fn tenant_directory_id(&self) -> Option<Uuid> {
        self.tenant_directory_id
    }

    #[must_use]
    pub fn issuer(&self) -> Option<&str> {
        self.issuer.as_deref()
    }

    pub fn resolve_tenant(&self, claims: &EllmgateClaims) -> Result<Uuid, GatewayError> {
        if let Some(raw) = claims.claim(&self.tenant_id_claim) {
            let claimed = Uuid::parse_str(raw).map_err(|_| {
                warn!(
                    claim = %self.tenant_id_claim,
                    "jwt tenant claim is present but is not a valid UUID"
                );
                GatewayError::Unauthenticated
            })?;
            if let Some(configured) = self.tenant_directory_id
                && claimed != configured
            {
                warn!(
                    claim = %self.tenant_id_claim,
                    "jwt tenant claim does not match the configured tenant directory id"
                );
                return Err(GatewayError::Unauthenticated);
            }
            return Ok(claimed);
        }

        if let Some(configured) = self.tenant_directory_id {
            debug!(
                claim = %self.tenant_id_claim,
                "jwt carries no tenant claim; using the configured tenant directory id"
            );
            return Ok(configured);
        }

        warn!(
            claim = %self.tenant_id_claim,
            "jwt carries no tenant claim and no tenant directory id is configured; \
             set {ENV_OIDC_TENANT_DIRECTORY_ID} to this deployment's tenant id"
        );
        Err(GatewayError::Unauthenticated)
    }

    pub fn require_matching_issuer<'a>(
        &self,
        claims: &'a EllmgateClaims,
    ) -> Result<&'a str, GatewayError> {
        let presented = claims.iss.as_deref().and_then(|raw| non_blank(Some(raw)));
        let Some(presented) = presented else {
            warn!("jwt carries no issuer claim; the principal cannot be scoped to an issuer");
            return Err(GatewayError::Unauthenticated);
        };
        if let Some(configured) = self.issuer.as_deref()
            && configured != presented
        {
            warn!("jwt issuer does not match the configured issuer");
            return Err(GatewayError::Unauthenticated);
        }
        Ok(presented)
    }
}

fn non_blank(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|value| !value.is_empty())
}

fn validated_claim_name(
    setting: &'static str,
    raw: Option<&str>,
) -> Result<Option<Arc<str>>, IdentityClaimConfigError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(IdentityClaimConfigError::EmptyClaimName { setting });
    }
    let lowered = trimmed.to_ascii_lowercase();
    if MUTABLE_IDENTITY_CLAIMS.contains(&lowered.as_str()) {
        return Err(IdentityClaimConfigError::MutableClaim {
            setting,
            claim: trimmed.to_string(),
        });
    }
    Ok(Some(Arc::from(trimmed)))
}

#[derive(Clone, Debug)]
pub struct AuthedUser {
    tenant: TenantId,
    user: UserId,
    email: Option<Arc<str>>,
    groups: Arc<[String]>,
    client_id: Option<Arc<str>>,
    issuer: Option<Arc<str>>,
    delegation: Option<Arc<crate::bot_delegation::Delegation>>,
}

impl AuthedUser {
    #[must_use]
    pub fn delegation(&self) -> Option<&crate::bot_delegation::Delegation> {
        self.delegation.as_deref()
    }

    #[must_use]
    pub fn claims_delegation(&self) -> bool {
        self.client_id() == Some(crate::bot_delegation::BOT_AZP)
    }

    #[must_use]
    pub fn issuer(&self) -> Option<&str> {
        self.issuer.as_deref()
    }

    #[cfg(any(test, feature = "testing"))]
    #[doc(hidden)]
    #[must_use]
    pub fn with_issuer(self, issuer: &str) -> Self {
        Self {
            issuer: Some(Arc::from(issuer)),
            ..self
        }
    }

    #[must_use]
    pub fn tenant(&self) -> TenantId {
        self.tenant
    }

    #[must_use]
    pub fn client_id(&self) -> Option<&str> {
        self.client_id.as_deref()
    }

    #[must_use]
    pub fn user(&self) -> UserId {
        self.user
    }

    #[must_use]
    pub fn email(&self) -> Option<&str> {
        self.email.as_deref()
    }

    #[must_use]
    pub fn groups(&self) -> &[String] {
        &self.groups
    }

    pub fn from_resolved(
        claims: &EllmgateClaims,
        tenant: TenantId,
        user: UserId,
        delegation: Option<Arc<crate::bot_delegation::Delegation>>,
    ) -> Self {
        Self {
            tenant,
            user,
            email: claims.email.as_deref().map(Arc::from),
            groups: claims.effective_groups().to_vec().into(),
            client_id: claims.client_id_str().map(Arc::from),
            issuer: claims.iss.as_deref().map(Arc::from),
            delegation,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[doc(hidden)]
    pub fn for_test(tenant: TenantId, user: UserId) -> Self {
        Self {
            tenant,
            user,
            email: None,
            groups: Arc::from([]),
            client_id: None,
            issuer: None,
            delegation: None,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[doc(hidden)]
    pub fn for_test_with_client(tenant: TenantId, user: UserId, client_id: &str) -> Self {
        Self {
            client_id: Some(Arc::from(client_id)),
            ..Self::for_test(tenant, user)
        }
    }

    pub fn from_service(tenant: TenantId, user: UserId) -> Self {
        Self {
            tenant,
            user,
            email: None,
            groups: Arc::from([]),
            client_id: None,
            issuer: None,
            delegation: None,
        }
    }

    pub fn from_integration(tenant: TenantId, user: UserId, label: String) -> Self {
        Self {
            tenant,
            user,
            email: Some(Arc::from(label)),
            groups: Arc::from([]),
            client_id: None,
            issuer: None,
            delegation: None,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct EllmgateClaims {
    sub: String,
    #[serde(default)]
    oid: Option<String>,
    #[serde(rename = "tid", default)]
    tenant_id: Option<String>,
    #[serde(default)]
    iss: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    groups: Option<Vec<String>>,
    #[serde(default)]
    roles: Option<Vec<String>>,
    exp: i64,
    #[serde(default)]
    pub iat: Option<i64>,
    #[serde(default)]
    azp: Option<String>,
    #[serde(rename = "client_id", default)]
    client_id_claim: Option<String>,
    #[serde(flatten)]
    additional: BTreeMap<String, serde_json::Value>,
}

impl EllmgateClaims {
    fn default_user_id_str(&self) -> &str {
        self.oid.as_deref().unwrap_or(&self.sub)
    }

    pub fn principal_hint(&self, identity: &IdentityClaimConfig) -> Result<&str, GatewayError> {
        match identity.user_id_claim() {
            Some(name) => self.claim(name).ok_or_else(|| {
                warn!(claim = %name, "jwt does not carry the configured user id claim");
                GatewayError::Unauthenticated
            }),
            None => non_blank(Some(self.default_user_id_str())).ok_or_else(|| {
                warn!("jwt carries neither an oid nor a sub claim");
                GatewayError::Unauthenticated
            }),
        }
    }

    #[must_use]
    pub fn issuer(&self) -> Option<&str> {
        non_blank(self.iss.as_deref())
    }

    #[must_use]
    pub fn credential_version(&self) -> Option<u64> {
        let Some(claim) = self.additional.get(CREDENTIAL_VERSION_CLAIM) else {
            return Some(0);
        };
        claim
            .as_u64()
            .filter(|version| *version <= MAX_SAFE_CREDENTIAL_VERSION)
    }

    #[must_use]
    pub fn email(&self) -> Option<&str> {
        non_blank(self.email.as_deref())
    }

    #[must_use]
    pub fn display_name(&self) -> Option<&str> {
        self.claim("name")
    }

    #[must_use]
    pub fn effective_groups(&self) -> &[String] {
        self.groups
            .as_deref()
            .or(self.roles.as_deref())
            .unwrap_or(&[])
    }

    fn claim(&self, name: &str) -> Option<&str> {
        let value = match name {
            "sub" => Some(self.sub.as_str()),
            "oid" => self.oid.as_deref(),
            "tid" => self.tenant_id.as_deref(),
            "iss" => self.iss.as_deref(),
            "email" => self.email.as_deref(),
            "azp" => self.azp.as_deref(),
            "client_id" => self.client_id_claim.as_deref(),
            other => self
                .additional
                .get(other)
                .and_then(serde_json::Value::as_str),
        };
        non_blank(value)
    }

    fn client_id_str(&self) -> Option<&str> {
        self.azp.as_deref().or(self.client_id_claim.as_deref())
    }

    #[must_use]
    pub fn client_id(&self) -> Option<&str> {
        non_blank(self.client_id_str())
    }

    #[must_use]
    pub fn claim_value(&self, name: &str) -> Option<&str> {
        self.claim(name)
    }

    #[must_use]
    pub fn extra(&self, name: &str) -> Option<&serde_json::Value> {
        self.additional.get(name)
    }

    #[must_use]
    pub fn expires_at(&self) -> i64 {
        self.exp
    }

    #[must_use]
    pub fn issued_at(&self) -> Option<i64> {
        self.iat.or_else(|| {
            self.additional
                .get("nbf")
                .and_then(serde_json::Value::as_i64)
        })
    }

    #[must_use]
    pub fn auth_time(&self) -> Option<i64> {
        self.additional
            .get("auth_time")
            .and_then(serde_json::Value::as_i64)
    }
}

#[cfg(test)]
#[path = "auth_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "auth_time_tests.rs"]
mod auth_time_tests;
