#[derive(Debug, Clone, thiserror::Error)]
pub enum TrustSyncError {
    #[error("trusted issuers are unavailable: {0}")]
    Unavailable(String),
    #[error("trusted issuers are unavailable; retrying after {} s as asked", .0.as_secs())]
    RetryAfter(std::time::Duration),
    #[error("trusted issuers document is invalid: {0}")]
    Invalid(String),
    #[error("trusted issuers document could not be verified: {0}")]
    Unverified(String),
    #[error("identity provider discovery failed: {0}")]
    Discovery(String),
}
