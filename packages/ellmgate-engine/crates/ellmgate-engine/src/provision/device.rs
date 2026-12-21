use serde_json::Value;

use crate::AppState;
use crate::enrollment::console::AdminConsole;
use crate::enrollment::managed::{self, AttachedProof, Refusal};
use crate::enrollment::managed_user_key::{
    ENROLLED_DEVICE_REQUIRED_MESSAGE, ENROLLED_DEVICE_REQUIRED_REASON,
};

use crate::enrollment::user_key::{device_cert_header, refresh_device_cert};

use super::outcome::{Provisioned, provision_failure};

pub(super) async fn enrolment_refusal(
    response: reqwest::Response,
    proof: Option<AttachedProof>,
) -> Option<Provisioned> {
    match managed::refusal(response, proof).await {
        Refusal::Revoked => Some(provision_failure(
            managed::REVOKED_MESSAGE,
            managed::REVOKED_REASON,
        )),
        Refusal::EnrolledDeviceRequired => Some(provision_failure(
            ENROLLED_DEVICE_REQUIRED_MESSAGE,
            ENROLLED_DEVICE_REQUIRED_REASON,
        )),
        Refusal::DeviceNotRecognised => Some(provision_failure(
            managed::DEVICE_NOT_RECOGNISED_MESSAGE,
            managed::DEVICE_NOT_RECOGNISED_REASON,
        )),
        Refusal::Other | Refusal::UserKeyRevoked | Refusal::UserKeyRejected => None,
    }
}

pub(super) fn bootstrap_subject(data: &Value) -> Option<String> {
    data.get("user")
        .and_then(|user| user.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

pub(super) async fn refresh_session_cert(
    state: &AppState,
    console: &AdminConsole,
    headers: &reqwest::header::HeaderMap,
) {
    let subject = state
        .storage
        .bound_identity()
        .map(|binding| binding.subject);
    refresh_device_cert(console, device_cert_header(headers), subject).await;
}
