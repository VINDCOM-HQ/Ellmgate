use std::sync::Mutex;
use std::time::{Duration, Instant};

use ellmgate_engine_api::enrollment::{EnrollmentPrepared, EnrollmentStatus};
use ellmgate_local_storage::SecureStore;
use zeroize::Zeroize;

use super::api_status::api_status;
use super::client::{
    EnrollAttempt, EnrollError, enroll, notify_unenroll, reported_device, transport_allowed,
};
use super::console::AdminConsole;
use super::enrolled_console::{forget_user_console, remember_user_console};
use super::local_state::{
    DeviceKey, forget_user_scope, load_device_key, load_revoked, read_anchor,
    write_user_enrolment_unlocked,
};
use super::policy::PolicyInput;
use super::protocol::{DeviceSigningKey, EnrollmentToken, parse_link, parse_token};
use super::record::{RecordSource, VerifiedRecord, load_user_record, newest, parse_record};
use super::report::{PendingSummary, StatusInputs, build_status, pending_status};
use super::reroot::RerootEffects;
use super::schema::record::{EnrollmentRecordV2, RecordVersion2};
use super::schema::wire::{EnrollmentSource, ServerProof};
use super::verify::VerifiedEnrollment;
use crate::config_signature::PublicKey;

pub(crate) const PENDING_TTL: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ServiceError {
    InvalidRequest,
    InvalidToken,
    InsecureConsole,
    ConsoleMismatch,
    ConsoleMisconfigured,
    UserEnrollmentDisabled,
    UnenrollForbidden,
    EnrollmentNeedsAdministrator,
    ElevationRequired,
    NoPending,
    FingerprintMismatch,
    Refused,
    Unavailable { retry_after: Option<u64> },
    Unverified,
    PolicyMismatch,
    Storage,
    Internal,
}

impl ServiceError {
    pub(crate) fn status(self) -> u16 {
        match self {
            Self::InvalidRequest | Self::InvalidToken | Self::InsecureConsole => 400,
            Self::UserEnrollmentDisabled
            | Self::UnenrollForbidden
            | Self::EnrollmentNeedsAdministrator
            | Self::ElevationRequired => 403,
            Self::ConsoleMismatch
            | Self::ConsoleMisconfigured
            | Self::NoPending
            | Self::FingerprintMismatch
            | Self::PolicyMismatch => 409,
            Self::Refused => 422,
            Self::Unverified => 502,
            Self::Unavailable { .. } | Self::Storage => 503,
            Self::Internal => 500,
        }
    }

    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::InvalidToken => "invalid_token",
            Self::InsecureConsole => "insecure_console",
            Self::ConsoleMismatch => "console_mismatch",
            Self::ConsoleMisconfigured => "console_misconfigured",
            Self::UserEnrollmentDisabled => "user_enrollment_disabled",
            Self::UnenrollForbidden => "unenroll_forbidden",
            Self::EnrollmentNeedsAdministrator | Self::ElevationRequired => "elevation_required",
            Self::NoPending => "no_pending_enrollment",
            Self::FingerprintMismatch => "fingerprint_mismatch",
            Self::Refused => "enrollment_refused",
            Self::Unavailable { .. } => "console_unavailable",
            Self::Unverified => "enrollment_unverified",
            Self::PolicyMismatch => "policy_mismatch",
            Self::Storage => "storage_unavailable",
            Self::Internal => "internal_error",
        }
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "The enrolment request is not valid.",
            Self::InvalidToken => "The enrolment token or link is not valid.",
            Self::InsecureConsole => "The admin console address must use HTTPS.",
            Self::ConsoleMismatch => "This device is managed by a different admin console.",
            Self::ConsoleMisconfigured => {
                "The admin console configured on this device is not valid."
            }
            Self::UserEnrollmentDisabled => {
                "Your organisation does not allow users to enrol this device."
            }
            Self::UnenrollForbidden => {
                "Unenrolling this device needs administrator rights. Ask your IT administrator."
            }
            Self::EnrollmentNeedsAdministrator => {
                "Enrolment needs administrator rights. Ask your IT administrator to enrol this device."
            }
            Self::ElevationRequired => "Machine enrolment changes need administrator rights.",
            Self::NoPending => "There is no enrolment waiting for confirmation.",
            Self::FingerprintMismatch => {
                "The confirmed deployment fingerprint does not match the admin console."
            }
            Self::Refused => "The admin console refused the enrolment token. Ask IT for a new one.",
            Self::Unavailable { .. } => {
                "The admin console could not be reached or is busy. Try again later."
            }
            Self::Unverified => "The admin console response could not be verified.",
            Self::PolicyMismatch => {
                "The admin console does not match this device's enrolment policy."
            }
            Self::Storage => "Protected local storage is unavailable.",
            Self::Internal => "The enrolment could not be completed.",
        }
    }

    pub(crate) fn retry_after(self) -> Option<u64> {
        match self {
            Self::Unavailable { retry_after } => retry_after,
            _ => None,
        }
    }

    pub(crate) fn from_enroll(error: EnrollError) -> Self {
        match error {
            EnrollError::Refused => Self::Refused,
            EnrollError::Unavailable { retry_after } => Self::Unavailable { retry_after },
            EnrollError::Verification(failure) if failure.is_policy_mismatch() => {
                Self::PolicyMismatch
            }
            EnrollError::Verification(_) => Self::Unverified,
            EnrollError::InsecureConsole => Self::InsecureConsole,
            EnrollError::Internal => Self::Internal,
        }
    }
}

pub(crate) enum Target {
    Link(String),
    Token { console_url: String, token: String },
}

impl Drop for Target {
    fn drop(&mut self) {
        match self {
            Self::Link(link) => link.zeroize(),
            Self::Token { token, .. } => token.zeroize(),
        }
    }
}

fn parse_target(target: &Target) -> Result<(AdminConsole, EnrollmentToken), ServiceError> {
    let (console_url, token) = match target {
        Target::Link(link) => parse_link(link).ok_or(ServiceError::InvalidToken)?,
        Target::Token { console_url, token } => (
            console_url.clone(),
            parse_token(token).ok_or(ServiceError::InvalidToken)?,
        ),
    };
    let console = AdminConsole::parse(&console_url).map_err(|_| ServiceError::InvalidRequest)?;
    if !transport_allowed(console.url()) {
        return Err(ServiceError::InsecureConsole);
    }
    Ok((console, token))
}

pub(crate) fn target_console(target: &Target) -> Result<AdminConsole, ServiceError> {
    parse_target(target).map(|(console, _)| console)
}

pub(crate) struct Pending {
    id: String,
    console: AdminConsole,
    device: DeviceSigningKey,
    verified: VerifiedEnrollment,
    rules: UserPolicy,
    expires: Instant,
}

pub(crate) struct Refusal {
    pub(crate) error: ServiceError,
    pub(crate) withdraw: Option<Box<Pending>>,
}

impl Refusal {
    fn without(error: ServiceError) -> Self {
        Self {
            error,
            withdraw: None,
        }
    }
}

impl Pending {
    pub(crate) fn console(&self) -> &AdminConsole {
        &self.console
    }

    pub(crate) fn enrollment_id(&self) -> &str {
        self.verified.enrollment_id()
    }

    fn status(&self) -> EnrollmentStatus {
        let key = self.verified.signing_key();
        api_status(pending_status(&PendingSummary {
            console: &self.console,
            deployment_id: self.verified.deployment_id(),
            enrollment_id: self.verified.enrollment_id(),
            key: &key,
        }))
    }
}

pub(crate) struct PendingSlot(Mutex<Option<Pending>>);

impl PendingSlot {
    pub(crate) const fn new() -> Self {
        Self(Mutex::new(None))
    }

    fn put(&self, pending: Pending) -> Result<Option<Pending>, ServiceError> {
        let mut slot = self.0.lock().map_err(|_| ServiceError::Internal)?;
        Ok(slot.replace(pending))
    }

    fn take_matching(&self, id: &str) -> Result<Pending, Refusal> {
        let mut slot = self
            .0
            .lock()
            .map_err(|_| Refusal::without(ServiceError::Internal))?;
        match slot.take() {
            Some(pending) if pending.id == id && pending.expires > Instant::now() => Ok(pending),
            withdraw => Err(Refusal {
                error: ServiceError::NoPending,
                withdraw: withdraw.map(Box::new),
            }),
        }
    }

    pub(crate) fn take_expired(&self) -> Option<Pending> {
        let mut slot = self.0.lock().ok()?;
        if slot
            .as_ref()
            .is_some_and(|pending| pending.expires <= Instant::now())
        {
            return slot.take();
        }
        None
    }

    #[cfg(test)]
    pub(crate) fn status(&self) -> Option<EnrollmentStatus> {
        let slot = self.0.lock().ok()?;
        slot.as_ref()
            .filter(|pending| pending.expires > Instant::now())
            .map(Pending::status)
    }
}

pub(crate) static PENDING: PendingSlot = PendingSlot::new();

fn new_pending_id() -> Result<String, ServiceError> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| ServiceError::Internal)?;
    Ok(hex::encode(bytes))
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct UserPolicy {
    pinned_keys: Vec<PublicKey>,
    expected_deployment: Option<String>,
}

fn user_policy(policy: &PolicyInput) -> Result<UserPolicy, ServiceError> {
    match policy {
        PolicyInput::Absent => Ok(UserPolicy {
            pinned_keys: Vec::new(),
            expected_deployment: None,
        }),
        PolicyInput::Usable(policy) if policy.allow_user_enrollment => Ok(UserPolicy {
            pinned_keys: policy.pinned_keys.clone(),
            expected_deployment: policy.expected_deployment_id.clone(),
        }),
        PolicyInput::Usable(_) | PolicyInput::Rejected => Err(ServiceError::UserEnrollmentDisabled),
    }
}

pub(crate) struct Prepared {
    pub(crate) reply: EnrollmentPrepared,
    pub(crate) replaced: Option<Pending>,
}

pub(crate) async fn prepare(
    http: &reqwest::Client,
    slot: &PendingSlot,
    configured: Option<&AdminConsole>,
    policy: impl FnOnce(&AdminConsole) -> PolicyInput,
    target: Target,
) -> Result<Prepared, ServiceError> {
    let (console, token) = parse_target(&target)?;
    drop(target);
    if configured.is_some_and(|configured| configured.url() != console.url()) {
        return Err(ServiceError::ConsoleMismatch);
    }
    let rules = user_policy(&policy(&console))?;
    let device = DeviceSigningKey::generate().ok_or(ServiceError::Internal)?;
    let verified = enroll(
        http,
        &EnrollAttempt {
            console_url: console.url(),
            token: &token,
            device: &device,
            pinned_keys: &rules.pinned_keys,
            expected_deployment: rules.expected_deployment.as_deref(),
            reported: reported_device(),
        },
    )
    .await
    .map_err(|error| {
        tracing::warn!(
            event = "enrollment",
            outcome = "failed",
            scope = "user",
            reason = error.reason(),
            "an enrolment attempt failed"
        );
        ServiceError::from_enroll(error)
    })?;
    let pending = Pending {
        id: new_pending_id()?,
        console,
        device,
        verified,
        rules,
        expires: Instant::now() + PENDING_TTL,
    };
    let reply = EnrollmentPrepared {
        flow_id: pending.id.clone(),
        expires_in_seconds: PENDING_TTL.as_secs(),
        enrollment: pending.status(),
    };
    let replaced = slot.put(pending)?;
    Ok(Prepared { reply, replaced })
}

pub(crate) fn take_confirmed(
    slot: &PendingSlot,
    id: &str,
    fingerprint: &str,
) -> Result<Pending, Refusal> {
    let pending = slot.take_matching(id)?;
    if pending.verified.fingerprint != fingerprint {
        return Err(Refusal {
            error: ServiceError::FingerprintMismatch,
            withdraw: Some(Box::new(pending)),
        });
    }
    Ok(pending)
}

pub(crate) fn take_cancelled(slot: &PendingSlot, id: &str) -> Result<Pending, Refusal> {
    slot.take_matching(id)
}

pub(crate) fn recheck(
    pending: &Pending,
    configured: Option<&AdminConsole>,
    policy: &PolicyInput,
) -> Result<(), ServiceError> {
    if configured.is_some_and(|configured| configured.url() != pending.console.url()) {
        return Err(ServiceError::ConsoleMismatch);
    }
    if user_policy(policy)? != pending.rules {
        return Err(ServiceError::PolicyMismatch);
    }
    Ok(())
}

fn user_record(verified: &VerifiedEnrollment) -> Option<EnrollmentRecordV2> {
    let response = &verified.response;
    Some(EnrollmentRecordV2 {
        v: RecordVersion2,
        enrollment_id: response.enrollment_id.clone(),
        deployment_id: response.deployment_id.clone(),
        console_url: response.console_url.clone(),
        signing_key: response.signing_key.clone(),
        enrolled_at: response.issued_at.clone(),
        source: EnrollmentSource::User,
        server_proof: ServerProof::try_from(String::from(response.server_proof.clone())).ok()?,
    })
}

pub(crate) fn committed_status(pending: &Pending, now_seconds: u64) -> Option<EnrollmentStatus> {
    let record = user_record(&pending.verified)?;
    let bytes = serde_json::to_vec(&record).ok()?;
    let verified = parse_record(&bytes, &pending.console, RecordSource::User, now_seconds).ok()?;
    Some(api_status(build_status(&StatusInputs {
        console: Some(&pending.console),
        record: Some(&verified),
        ..StatusInputs::default()
    })))
}

pub(crate) fn commit(
    store: &SecureStore,
    pending: &Pending,
    remember_console: bool,
) -> Result<(), ServiceError> {
    let record = user_record(&pending.verified).ok_or(ServiceError::Internal)?;
    if remember_console {
        remember_user_console(pending.console.url()).map_err(|_| ServiceError::Storage)?;
    }
    let written = store.with_exclusive_lock(|| {
        write_user_enrolment_unlocked(
            store,
            &pending.console,
            &record,
            pending.verified.enrollment_id(),
            &pending.device,
        )
    });
    if written.is_err() {
        if remember_console {
            let _ = forget_user_console(pending.console.url());
        }
        return Err(ServiceError::Storage);
    }
    tracing::info!(
        event = "enrollment",
        outcome = "enrolled",
        scope = "user",
        "this device was enrolled to an admin console"
    );
    Ok(())
}

pub(crate) async fn discard(http: &reqwest::Client, pending: Pending) {
    let notified = notify_unenroll(
        http,
        pending.console.url(),
        &pending.device,
        pending.verified.enrollment_id(),
    )
    .await;
    tracing::info!(
        event = "enrollment",
        outcome = "discarded",
        console_notified = notified.is_ok(),
        "an unconfirmed enrolment was discarded"
    );
}

pub(crate) struct UserStatusInputs<'a> {
    pub(crate) console: Option<&'a AdminConsole>,
    pub(crate) policy: &'a PolicyInput,
    pub(crate) machine_record: Option<VerifiedRecord>,
    pub(crate) now_seconds: u64,
    pub(crate) enrolled_console: Option<&'a str>,
}

pub(crate) fn enrolled_with_another_console(
    configured: &AdminConsole,
    enrolled_console: Option<&str>,
) -> bool {
    enrolled_console.is_some_and(|enrolled| enrolled != configured.url())
}

pub(crate) fn user_status(
    store: &SecureStore,
    inputs: UserStatusInputs<'_>,
) -> Result<EnrollmentStatus, ServiceError> {
    let Some(console) = inputs.console else {
        return Ok(api_status(build_status(&StatusInputs::default())));
    };
    let expected = inputs
        .policy
        .usable()
        .and_then(|policy| policy.expected_deployment_id.clone());
    let allows_user = !matches!(inputs.policy, PolicyInput::Rejected)
        && inputs
            .policy
            .usable()
            .is_none_or(|policy| policy.allow_user_enrollment);
    let user = if allows_user {
        load_user_record(store, console, inputs.now_seconds)
            .map_err(|_| ServiceError::Storage)?
            .filter(|record| {
                expected
                    .as_deref()
                    .is_none_or(|expected| expected == record.deployment_id)
            })
    } else {
        None
    };
    let record = newest(inputs.machine_record, user);
    let anchor = read_anchor(store, console).map_err(|_| ServiceError::Storage)?;
    let revoked = load_revoked(store, console).map_err(|_| ServiceError::Storage)?;
    if record.is_none()
        && anchor.is_none()
        && enrolled_with_another_console(console, inputs.enrolled_console)
    {
        return Ok(api_status(build_status(&StatusInputs {
            console: Some(console),
            enrolled_elsewhere: true,
            ..StatusInputs::default()
        })));
    }
    Ok(api_status(build_status(&StatusInputs {
        console: Some(console),
        record: record.as_ref(),
        anchor: anchor.as_ref(),
        revoked_enrollment: revoked.as_ref().map(|marker| marker.enrollment_id.as_ref()),
        expected_deployment: expected.as_deref(),
        enrolled_elsewhere: false,
    })))
}

pub(crate) fn forget_user(
    store: &SecureStore,
    console: &AdminConsole,
    effects: &dyn RerootEffects,
) -> Result<Option<DeviceKey>, ServiceError> {
    let device = load_device_key(store, console).ok().flatten();
    forget_user_scope(store, console).map_err(|_| ServiceError::Storage)?;
    effects
        .remove_cached_config()
        .map_err(|_| ServiceError::Storage)?;
    effects.drop_bearer();
    effects.clear_config_etag();
    effects
        .forget_device_credential(console)
        .map_err(|_| ServiceError::Storage)?;
    effects
        .clear_identity_cache()
        .map_err(|_| ServiceError::Storage)?;
    forget_user_console(console.url()).map_err(|_| ServiceError::Storage)?;
    tracing::info!(
        event = "enrollment",
        outcome = "unenrolled",
        scope = "user",
        "this device was unenrolled for the current user"
    );
    Ok(device)
}

pub(crate) async fn notify_forgotten(
    http: &reqwest::Client,
    console: &AdminConsole,
    device: Option<DeviceKey>,
) -> bool {
    let Some(device) = device else {
        return false;
    };
    notify_unenroll(http, console.url(), &device.key, &device.enrollment_id)
        .await
        .is_ok()
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
