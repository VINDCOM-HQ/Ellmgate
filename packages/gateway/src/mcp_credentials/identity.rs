use std::fmt;

use serde::Serialize;
use thiserror::Error;

use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};
use crate::mcp_resource::{MAX_MCP_RESOURCE_IDENTIFIER_LEN, canonical_mcp_resource_identifier};

pub const MCP_CREDENTIAL_PURPOSE_DEFAULT: &str = "mcp_access";
pub const MAX_IDENTITY_LABEL_LEN: usize = 256;
pub const MAX_RESOURCE_AUDIENCE_LEN: usize = MAX_MCP_RESOURCE_IDENTIFIER_LEN;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum McpIdentityError {
    #[error("mcp server id must be 1..=256 printable ascii characters")]
    ServerId,
    #[error("mcp credential purpose must be 1..=256 printable ascii characters")]
    Purpose,
    #[error("mcp resource audience must be an absolute http(s) url with a host and no userinfo")]
    Audience,
    #[error("mcp issuer must be an absolute http(s) url with a host and no userinfo")]
    Issuer,
    #[error("mcp audience binding must be provider_asserted or gateway_only")]
    AudienceBinding,
}

fn is_printable_ascii_label(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= MAX_IDENTITY_LABEL_LEN
        && raw.bytes().all(|byte| byte.is_ascii_graphic())
}

macro_rules! identity_label {
    ($name:ident, $error:expr) => {
        #[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            pub fn parse(raw: &str) -> Result<Self, McpIdentityError> {
                let trimmed = raw.trim();
                if !is_printable_ascii_label(trimmed) {
                    return Err($error);
                }
                Ok(Self(trimmed.to_string()))
            }

            #[must_use]
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, concat!(stringify!($name), "({:?})"), self.0)
            }
        }
    };
}

identity_label!(McpServerId, McpIdentityError::ServerId);
identity_label!(McpCredentialPurpose, McpIdentityError::Purpose);

impl McpCredentialPurpose {
    pub fn default_purpose() -> Self {
        Self(MCP_CREDENTIAL_PURPOSE_DEFAULT.to_string())
    }
}

#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct McpResourceAudience(String);

impl McpResourceAudience {
    pub fn canonicalise(raw: &str) -> Result<Self, McpIdentityError> {
        canonical_mcp_resource_identifier(raw)
            .map(Self)
            .ok_or(McpIdentityError::Audience)
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn matches(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}

impl fmt::Display for McpResourceAudience {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for McpResourceAudience {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "McpResourceAudience({:?})", self.0)
    }
}

#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct McpIssuer(String);

impl McpIssuer {
    pub fn canonicalise(raw: &str) -> Result<Self, McpIdentityError> {
        canonical_mcp_resource_identifier(raw)
            .map(Self)
            .ok_or(McpIdentityError::Issuer)
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for McpIssuer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for McpIssuer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "McpIssuer({:?})", self.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum McpCredentialSlot {
    Access,
    Refresh,
}

impl McpCredentialSlot {
    #[must_use]
    pub const fn as_wire(self) -> &'static str {
        match self {
            Self::Access => "access",
            Self::Refresh => "refresh",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpAudienceBinding {
    ProviderAsserted,
    GatewayOnly,
}

impl McpAudienceBinding {
    #[must_use]
    pub const fn to_wire(self) -> ellmgate_gateway_api::mcp::McpAudienceBinding {
        match self {
            Self::ProviderAsserted => {
                ellmgate_gateway_api::mcp::McpAudienceBinding::ProviderAsserted
            }
            Self::GatewayOnly => ellmgate_gateway_api::mcp::McpAudienceBinding::GatewayOnly,
        }
    }

    #[must_use]
    pub const fn as_wire(self) -> &'static str {
        match self {
            Self::ProviderAsserted => "provider_asserted",
            Self::GatewayOnly => "gateway_only",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, McpIdentityError> {
        match raw.trim() {
            "provider_asserted" => Ok(Self::ProviderAsserted),
            "gateway_only" => Ok(Self::GatewayOnly),
            _ => Err(McpIdentityError::AudienceBinding),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct McpCredentialKey {
    pub tenant: TenantId,
    pub user: UserId,
    pub mcp_server_id: McpServerId,
    pub purpose: McpCredentialPurpose,
}

impl McpCredentialKey {
    #[must_use]
    pub const fn new(
        tenant: TenantId,
        user: UserId,
        mcp_server_id: McpServerId,
        purpose: McpCredentialPurpose,
    ) -> Self {
        Self {
            tenant,
            user,
            mcp_server_id,
            purpose,
        }
    }

    #[must_use]
    pub fn for_principal(
        authed: &AuthedUser,
        mcp_server_id: McpServerId,
        purpose: McpCredentialPurpose,
    ) -> Self {
        Self {
            tenant: authed.tenant(),
            user: authed.user(),
            mcp_server_id,
            purpose,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::credentials::credential_url;

    #[test]
    fn labels_reject_control_characters_whitespace_and_non_ascii() {
        assert!(McpServerId::parse("").is_err());
        assert!(McpServerId::parse("   ").is_err());
        assert!(McpServerId::parse("a b").is_err());
        assert!(McpServerId::parse("a\0b").is_err());
        assert!(McpServerId::parse("a\nb").is_err());
        assert!(McpServerId::parse("sérver").is_err());
        assert!(McpServerId::parse(&"a".repeat(MAX_IDENTITY_LABEL_LEN + 1)).is_err());
        assert_eq!(
            McpServerId::parse("  01J8-github  ").expect("id").as_str(),
            "01J8-github"
        );
    }

    #[test]
    fn audience_canonicalisation_folds_only_equivalent_spellings() {
        let cases = [
            ("https://MCP.Example.COM/mcp", "https://mcp.example.com/mcp"),
            (
                "https://mcp.example.com:443/mcp",
                "https://mcp.example.com/mcp",
            ),
            (
                "https://mcp.example.com/mcp/",
                "https://mcp.example.com/mcp",
            ),
            (
                "https://mcp.example.com/mcp?x=1#frag",
                "https://mcp.example.com/mcp",
            ),
            ("https://mcp.example.com", "https://mcp.example.com"),
            ("https://mcp.example.com/", "https://mcp.example.com"),
            (
                "https://mcp.example.com:8443/mcp",
                "https://mcp.example.com:8443/mcp",
            ),
            ("http://[::1]:8443/mcp", "http://[::1]:8443/mcp"),
            ("https:///mcp", "https://mcp"),
        ];
        for (raw, expected) in cases {
            assert_eq!(
                McpResourceAudience::canonicalise(raw)
                    .expect("canonical")
                    .as_str(),
                expected,
                "canonicalising {raw}"
            );
        }
    }

    #[test]
    fn canonicalisation_is_whatwg_conformant_so_both_planes_fold_identically() {
        assert_eq!(
            McpResourceAudience::canonicalise("https:///mcp")
                .expect("audience")
                .as_str(),
            McpResourceAudience::canonicalise("https://mcp")
                .expect("audience")
                .as_str(),
            "an extra authority slash is absorbed by the WHATWG URL parser; folding it \
             the same way on both the store and the resolve side is what keeps the \
             equality check from ever disagreeing with itself"
        );
    }

    #[test]
    fn distinct_servers_never_canonicalise_to_the_same_audience() {
        let a = McpResourceAudience::canonicalise("https://mcp.example.com/mcp").expect("a");
        let b = McpResourceAudience::canonicalise("https://evil.example.com/mcp").expect("b");
        let c = McpResourceAudience::canonicalise("https://mcp.example.com/other").expect("c");
        let d = McpResourceAudience::canonicalise("https://mcp.example.com:8443/mcp").expect("d");
        assert!(!a.matches(&b));
        assert!(!a.matches(&c));
        assert!(!a.matches(&d));
    }

    #[test]
    fn audience_rejects_non_http_schemes_userinfo_and_relative_urls() {
        let credentialled = credential_url("https", "user", "pass", "mcp.example.com/mcp");
        for raw in [
            "",
            "/mcp",
            "mcp.example.com/mcp",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://mcp.example.com/mcp",
            credentialled.as_str(),
            "https://user@mcp.example.com/mcp",
        ] {
            assert!(
                McpResourceAudience::canonicalise(raw).is_err(),
                "{raw} must not canonicalise into a usable audience"
            );
        }
    }

    #[test]
    fn issuer_uses_the_same_canonicalisation_and_rejections_as_the_audience() {
        assert_eq!(
            McpIssuer::canonicalise("https://Auth.Example.COM/")
                .expect("issuer")
                .as_str(),
            "https://auth.example.com"
        );
        assert_eq!(
            McpIssuer::canonicalise("not-a-url").unwrap_err(),
            McpIdentityError::Issuer
        );
        assert!(
            McpIssuer::canonicalise(&credential_url("https", "user", "pw", "auth.example.com"))
                .is_err()
        );
    }

    #[test]
    fn audience_binding_round_trips_through_its_wire_form_and_rejects_anything_else() {
        for binding in [
            McpAudienceBinding::ProviderAsserted,
            McpAudienceBinding::GatewayOnly,
        ] {
            assert_eq!(McpAudienceBinding::parse(binding.as_wire()), Ok(binding));
        }
        assert_eq!(
            McpAudienceBinding::parse("bound"),
            Err(McpIdentityError::AudienceBinding),
            "an unrecognised binding must never fall back to the stronger claim"
        );
        assert!(McpAudienceBinding::parse("").is_err());
    }

    #[test]
    fn default_purpose_is_stable() {
        assert_eq!(
            McpCredentialPurpose::default_purpose().as_str(),
            MCP_CREDENTIAL_PURPOSE_DEFAULT
        );
    }
}
