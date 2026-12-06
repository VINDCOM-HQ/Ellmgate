use gateway_core::auth_context::WEBUI_CLIENT_TYPE;

use crate::auth_context::AuthContext;
use crate::device_assertion::DeviceStanding;

#[must_use]
pub fn settle(authed: AuthContext, standing: DeviceStanding) -> AuthContext {
    if standing == DeviceStanding::EnrolledDevice || !authed.claims_engine_client() {
        return authed;
    }
    tracing::info!(
        event = "client_claim",
        outcome = "engine_claim_unproven",
        "an engine client claim without an enrolled device assertion is treated as the WebUI"
    );
    authed.with_client_type(Some(WEBUI_CLIENT_TYPE))
}

#[cfg(test)]
#[path = "client_claim_tests.rs"]
mod tests;
