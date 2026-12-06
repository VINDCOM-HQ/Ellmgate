use axum::response::{IntoResponse, Response};

use crate::AppState;
use crate::config_trust::Resolution;
use crate::deployment_binding::RuntimeIdentityError;
use crate::enrollment::console::AdminConsole;
use crate::enrollment::managed_user_key::ENROLLED_DEVICE_REQUIRED_MESSAGE;
use crate::enrollment::user_key::{Registration, ensure};
use crate::storage::StorageBinding;

pub(super) fn enrolled_device_required_response() -> Response {
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::EnrolledDeviceRequired)
        .with_message(ENROLLED_DEVICE_REQUIRED_MESSAGE)
        .into_response()
}

pub(super) struct IdentityRequest<'a> {
    pub(super) console: &'a AdminConsole,
    pub(super) token: &'a str,
    pub(super) resolution: &'a Resolution,
    pub(super) fresh: bool,
}

pub(super) async fn verify_identity(
    state: &AppState,
    request: &IdentityRequest<'_>,
) -> Result<StorageBinding, RuntimeIdentityError> {
    let verify = || {
        crate::deployment_binding::verify_runtime_identity(
            state,
            request.console,
            request.token,
            request.resolution,
            request.fresh,
        )
    };
    let verification = verify().await;
    if matches!(
        verification,
        Err(RuntimeIdentityError::EnrolledDeviceRequired)
    ) && ensure(&state.client, request.console, request.token, None)
        .await
        .has_key()
    {
        return verify().await;
    }
    verification
}

pub(super) async fn machine_revoked_after_registration(
    state: &AppState,
    console: &AdminConsole,
    token: &str,
    identity: &crate::storage::StorageBinding,
) -> bool {
    ensure(&state.client, console, token, Some(identity)).await == Registration::MachineRevoked
}
