use axum::http::HeaderMap;
use secrecy::ExposeSecret;

use crate::dpop::constant_time_eq;
use crate::error::{GatewayError, Result};
use crate::state::ConsoleToGatewayToken;

pub(crate) fn require_service_token(
    headers: &HeaderMap,
    expected: &ConsoleToGatewayToken,
) -> Result<()> {
    let presented = crate::request_facts::bearer_token(headers)
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .ok_or(GatewayError::Unauthenticated)?;
    let expected_str = expected.0.expose_secret();
    if constant_time_eq(presented.as_bytes(), expected_str.as_bytes()) {
        Ok(())
    } else {
        tracing::warn!(
            event = "admin_service_token_rejected",
            "admin endpoint rejected: invalid or missing console service token"
        );
        Err(GatewayError::Unauthenticated)
    }
}

#[cfg(test)]
#[path = "admin_tests.rs"]
mod tests;
