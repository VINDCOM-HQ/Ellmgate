mod aad;
mod identity;
mod model;
mod refresh;
mod store;
#[cfg(any(test, feature = "testing"))]
mod stub;
mod vault;

pub use aad::{
    AAD_KEY_AUDIENCE, AAD_KEY_AUDIENCE_BINDING, AAD_KEY_GENERATION, AAD_KEY_ISSUER,
    AAD_KEY_MCP_SERVER, AAD_KEY_PURPOSE, AAD_KEY_SLOT, AAD_KEY_TENANT, AAD_KEY_USER,
    MAX_AAD_CONTEXT_ENTRIES, MAX_AAD_CONTEXT_KEY_LEN, MAX_AAD_CONTEXT_VALUE_LEN, McpCredentialAad,
    SEALED_FIELD_AAD_DOMAIN_LABEL, SealedFieldAadError, encode_sealed_field_aad,
};
pub use identity::{
    MAX_IDENTITY_LABEL_LEN, MAX_RESOURCE_AUDIENCE_LEN, MCP_CREDENTIAL_PURPOSE_DEFAULT,
    McpAudienceBinding, McpCredentialKey, McpCredentialPurpose, McpCredentialSlot,
    McpIdentityError, McpIssuer, McpResourceAudience, McpServerId,
};
pub use model::{
    McpAccessToken, McpCredentialDenial, McpCredentialDenialReason, McpCredentialResolution,
    McpCredentialState, McpCredentialStatus, McpReauthentication, McpReauthenticationReason,
    McpRevocableCredential, McpRevocation, McpServerCredentialPurge, McpTokenType,
    NewMcpCredential, UnsupportedMcpTokenType,
};
pub use refresh::{
    McpRefreshError, McpRefreshOutcome, McpRefreshRequest, McpTokenRefresher,
    UnconfiguredMcpTokenRefresher,
};
pub use vault::{ACCESS_TOKEN_REFRESH_SKEW_SECONDS, McpCredentialVault, McpPerUserCredentials};

#[cfg(any(test, feature = "testing"))]
pub use stub::{StubCredentialOutcome, StubPerUserCredentials};
