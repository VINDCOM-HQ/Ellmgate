use desktop_oidc::TokenError;
use desktop_oidc::refresh::{RefreshNext, next_after};
use ellmgate_client::idp_refusal::Source;
use ellmgate_client::{Client, SessionEnd};
use ellmgate_tui_core::config::{AuthConfig, IdpType};

pub(crate) fn source_for(config: &AuthConfig) -> Source {
    match config.idp_type {
        IdpType::Local => Source::Community,
        IdpType::Oidc => Source::Enterprise,
    }
}

pub(crate) fn next_after_refresh_failure(config: &AuthConfig, error: &TokenError) -> RefreshNext {
    next_after(error, source_for(config))
}

pub(crate) async fn end_after_refusal(client: &Client) {
    if client.end_session(SessionEnd::IdpRefused).await.is_err() {
        tracing::warn!(
            event = "session_end",
            outcome = "not_delivered",
            "the identity provider refusal could not be reported to the local engine"
        );
    }
}

#[cfg(test)]
#[path = "session_end_tests.rs"]
mod tests;
