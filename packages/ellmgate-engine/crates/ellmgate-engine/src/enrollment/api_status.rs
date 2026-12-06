use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::enrollment as api;

use super::schema::status::{
    EnrollmentState, EnrollmentStatus, RawUserKeyStatus, UserKeyBinding, UserKeyState,
    UserKeyStatus,
};
use super::schema::wire::EnrollmentSource;

fn state(state: EnrollmentState) -> api::EnrollmentState {
    match state {
        EnrollmentState::Unenrolled => api::EnrollmentState::Unenrolled,
        EnrollmentState::Enrolled => api::EnrollmentState::Enrolled,
        EnrollmentState::Mismatch => api::EnrollmentState::Mismatch,
        EnrollmentState::Revoked => api::EnrollmentState::Revoked,
        EnrollmentState::Pending => api::EnrollmentState::Pending,
    }
}

fn source(source: EnrollmentSource) -> api::EnrollmentSource {
    match source {
        EnrollmentSource::Mdm => api::EnrollmentSource::Mdm,
        EnrollmentSource::User => api::EnrollmentSource::User,
    }
}

fn key_state(state: UserKeyState) -> api::UserKeyState {
    match state {
        UserKeyState::None => api::UserKeyState::None,
        UserKeyState::Active => api::UserKeyState::Active,
        UserKeyState::Blocked => api::UserKeyState::Blocked,
        UserKeyState::CapReached => api::UserKeyState::CapReached,
    }
}

fn binding(binding: UserKeyBinding) -> api::UserKeyBinding {
    match binding {
        UserKeyBinding::MachineAttested => api::UserKeyBinding::MachineAttested,
        UserKeyBinding::Asserted => api::UserKeyBinding::Asserted,
    }
}

pub(in crate::enrollment) fn api_user_key(status: UserKeyStatus) -> api::EnrollmentUserKeyStatus {
    let raw = RawUserKeyStatus::from(status);
    api::EnrollmentUserKeyStatus {
        state: key_state(raw.state),
        binding: raw.binding.map(binding),
        attested_age_seconds: raw.attested_age_seconds,
    }
}

pub(in crate::enrollment) fn api_status(status: EnrollmentStatus) -> api::EnrollmentStatus {
    api::EnrollmentStatus {
        state: state(status.state),
        console_host: status.console_host.map(String::from),
        console_url: status.console_url.map(String::from),
        deployment_fingerprint: status.deployment_fingerprint.map(String::from),
        enrollment_id: status.enrollment_id.map(String::from),
        enrolled_at: status
            .enrolled_at
            .and_then(|enrolled_at| Timestamp::parse(enrolled_at.as_ref()).ok()),
        source: status.source.map(source),
        kid: status.kid.map(String::from),
        recovery_kid: status.recovery_kid.map(String::from),
        user_key: status.user_key.map(api_user_key),
    }
}

#[cfg(test)]
#[path = "api_status_tests.rs"]
mod tests;
