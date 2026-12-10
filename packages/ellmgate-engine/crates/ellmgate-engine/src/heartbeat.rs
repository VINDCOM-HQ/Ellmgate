use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};

use crate::AppState;
use crate::clock;
use crate::device_api::DataBody;
use crate::device_api::heartbeat::{
    AgentType, BlockedReason, ConfigStatus, HEARTBEAT_PATH, HeartbeatRequest, HeartbeatResponse,
    IssuedDevice, PresentedDevice,
};
use crate::heartbeat_device::{HeartbeatCredential, RegistrationBackoff};
use ellmgate_engine_api::event_data::UsageBlockedReason;

const HEARTBEAT_INTERVAL_SECS: u64 = 60;
const HEARTBEAT_TIMEOUT_SECS: u64 = 10;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct BlockState {
    blocked: bool,
    reason: Option<UsageBlockedReason>,
    until: Option<String>,
}

pub(crate) const ACCOUNT_SUSPENDED_TEXT: &str =
    "Your account has been suspended by your organisation.";
pub(crate) const REGISTRATION_REVOKED_TEXT: &str =
    "This device's registration was revoked. Ask your administrator to enrol it again.";
pub(crate) const LICENSE_NOT_ACTIVATED_TEXT: &str =
    "This Ellmgate deployment has no active licence. Contact your administrator.";
pub(crate) const QUOTA_EXCEEDED_TEXT: &str =
    "Usage limit reached. Contact your administrator to continue.";

pub(crate) fn blocked_text(reason: Option<UsageBlockedReason>) -> &'static str {
    match reason {
        Some(UsageBlockedReason::AccountSuspended) => ACCOUNT_SUSPENDED_TEXT,
        Some(UsageBlockedReason::RegistrationRevoked) => REGISTRATION_REVOKED_TEXT,
        Some(UsageBlockedReason::LicenseNotActivated) => LICENSE_NOT_ACTIVATED_TEXT,
        Some(UsageBlockedReason::QuotaExceeded) | None => QUOTA_EXCEEDED_TEXT,
    }
}

fn usage_reason(reason: BlockedReason) -> UsageBlockedReason {
    match reason {
        BlockedReason::AccountSuspended => UsageBlockedReason::AccountSuspended,
        BlockedReason::RegistrationRevoked => UsageBlockedReason::RegistrationRevoked,
        BlockedReason::LicenseNotActivated => UsageBlockedReason::LicenseNotActivated,
        BlockedReason::QuotaExceeded => UsageBlockedReason::QuotaExceeded,
    }
}

static BLOCK_STATE: OnceLock<Mutex<BlockState>> = OnceLock::new();

fn block_state() -> &'static Mutex<BlockState> {
    BLOCK_STATE.get_or_init(|| Mutex::new(BlockState::default()))
}

pub(crate) fn block_reason() -> Option<Option<UsageBlockedReason>> {
    block_reason_in(block_state())
}

fn block_reason_in(slot: &Mutex<BlockState>) -> Option<Option<UsageBlockedReason>> {
    let guard = slot.lock().ok()?;
    guard.blocked.then_some(guard.reason)
}

fn replace_block_state(slot: &Mutex<BlockState>, next: BlockState) -> bool {
    let Ok(mut guard) = slot.lock() else {
        return false;
    };
    let changed = guard.blocked != next.blocked
        || (next.blocked && (guard.reason != next.reason || guard.until != next.until));
    *guard = next;
    changed
}

fn set_block_state(next: BlockState) {
    replace_block_state(block_state(), next);
}

fn agent_version() -> &'static str {
    ellmgate_product_version::current()
}

fn engine_version() -> &'static str {
    ellmgate_product_version::current()
}

const HOST_AGENT_TYPES: &[&str] = &["tui", "desktop", "vscode"];
const DEFAULT_AGENT_TYPE: &str = "tui";
const MAX_AGENT_VERSION_LEN: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostClient {
    pub agent_type: String,
    pub agent_version: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InvalidHostClient;

fn host_client_slot() -> &'static Mutex<Option<HostClient>> {
    static HOST_CLIENT: OnceLock<Mutex<Option<HostClient>>> = OnceLock::new();
    HOST_CLIENT.get_or_init(|| Mutex::new(None))
}

fn wake_signal() -> &'static tokio::sync::Notify {
    static CHANGED: OnceLock<tokio::sync::Notify> = OnceLock::new();
    CHANGED.get_or_init(tokio::sync::Notify::new)
}

fn valid_agent_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_AGENT_VERSION_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'_'))
}

pub(crate) fn validate_host_client(
    agent_type: Option<&str>,
    claimed_version: Option<&str>,
) -> Result<Option<HostClient>, InvalidHostClient> {
    match (agent_type, claimed_version) {
        (None, None) => Ok(None),
        (Some(kind), version) => {
            if !HOST_AGENT_TYPES.contains(&kind) {
                return Err(InvalidHostClient);
            }
            if version.is_some_and(|value| !valid_agent_version(value)) {
                return Err(InvalidHostClient);
            }
            Ok(Some(HostClient {
                agent_type: kind.to_string(),
                agent_version: version.unwrap_or(agent_version()).to_string(),
            }))
        }
        (None, Some(_)) => Err(InvalidHostClient),
    }
}

pub(crate) fn wake() {
    wake_signal().notify_one();
}

pub(crate) fn set_host_client(client: HostClient) {
    let Ok(mut guard) = host_client_slot().lock() else {
        return;
    };
    if guard.as_ref() == Some(&client) {
        return;
    }
    *guard = Some(client);
    wake_signal().notify_one();
}

fn reported_client() -> HostClient {
    host_client_slot()
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .unwrap_or_else(|| HostClient {
            agent_type: DEFAULT_AGENT_TYPE.to_string(),
            agent_version: agent_version().to_string(),
        })
}

pub(crate) fn reported_agent_type() -> String {
    reported_client().agent_type
}

#[derive(Clone, Debug)]
struct HostDetails {
    hostname: String,
    machine_upn: Option<String>,
}

fn heartbeat_body(
    host: &HostDetails,
    uptime_secs: u64,
    device: Option<PresentedDevice>,
    console_contract: Option<u32>,
) -> HeartbeatRequest {
    let client = reported_client();
    let accepts = |needed: u32| crate::console_contract::accepts(console_contract, needed);
    HeartbeatRequest {
        hostname: host.hostname.clone(),
        machine_upn: host.machine_upn.clone(),
        agent_type: AgentType::from_name(&client.agent_type).unwrap_or(AgentType::Tui),
        agent_version: client.agent_version,
        engine_version: Some(engine_version().to_string()),
        config_status: config_status(crate::provision::config_format_status())
            .filter(|status| accepts(status_contract(*status))),
        config_contract: accepts(crate::console_contract::HEARTBEAT_CONFIG_CONTRACT)
            .then_some(ellmgate_engine_config::ENGINE_CONTRACT),
        session_count: 0,
        uptime_seconds: uptime_secs,
        device,
        execution: accepts(crate::console_contract::HEARTBEAT_EXECUTION).then(execution_report),
    }
}

const fn status_contract(status: ConfigStatus) -> u32 {
    match status {
        ConfigStatus::ConfigFormatUnsupported => 0,
        ConfigStatus::EngineUpdateRequired => {
            crate::console_contract::HEARTBEAT_ENGINE_UPDATE_REQUIRED
        }
    }
}

fn execution_report() -> crate::device_api::heartbeat::ExecutionReport {
    let privilege = crate::elevated_execution::privilege();
    crate::device_api::heartbeat::ExecutionReport {
        elevated: privilege.elevated,
        kinds: crate::elevated_execution::report_kinds(&privilege),
    }
}

fn config_status(status: Option<&str>) -> Option<ConfigStatus> {
    match status {
        Some(crate::provision::CONFIG_FORMAT_UNSUPPORTED) => {
            Some(ConfigStatus::ConfigFormatUnsupported)
        }
        Some(crate::provision::ENGINE_UPDATE_REQUIRED) => Some(ConfigStatus::EngineUpdateRequired),
        _ => None,
    }
}

pub async fn watch(state: AppState) {
    let host = HostDetails {
        hostname: crate::host_identity::resolve_hostname(),
        machine_upn: crate::host_identity::resolve_machine_upn(),
    };
    let started_at = clock::now_ms();
    loop {
        send_heartbeat(&state, &host, started_at).await;
        tokio::select! {
            () = tokio::time::sleep(Duration::from_secs(HEARTBEAT_INTERVAL_SECS)) => {}
            () = wake_signal().notified() => {}
        }
    }
}

async fn send_heartbeat(state: &AppState, host: &HostDetails, started_at: u64) {
    let Ok(Some(console)) = crate::enrollment::console::resolve_admin_console() else {
        return;
    };
    let base_url = console.url();
    let Some(bearer) = crate::provision::read_bearer() else {
        return;
    };

    if crate::enrollment::managed_user_key::reregistration_attempt_due(clock::now_ms() / 1000) {
        crate::enrollment::user_key::ensure(
            &state.client,
            &console,
            &bearer,
            state.storage.bound_identity().as_ref(),
        )
        .await;
    }
    let Ok(proof) = crate::enrollment::managed::request_proof(
        &console,
        crate::enrollment::protocol::ProofPurpose::Heartbeat,
        None,
        Some(&bearer),
    )
    .await
    else {
        return;
    };

    let device = match device_credential_plan(&console) {
        HeartbeatCredential::Present(device) => Some(PresentedDevice {
            id: device.id,
            secret: device.secret,
        }),
        HeartbeatCredential::Register { attempt } => {
            if attempt > 1 {
                tracing::warn!(
                    event = "device_credential",
                    reason = "re_registering",
                    attempt,
                    "no device credential could be stored after the previous registration"
                );
            }
            None
        }
        HeartbeatCredential::Skip { retry_in } => {
            tracing::debug!(
                event = "device_credential",
                reason = "registration_backoff",
                retry_in_secs = retry_in.as_secs(),
                "heartbeat skipped until another device registration is allowed"
            );
            return;
        }
    };
    let uptime_secs = clock::now_ms().saturating_sub(started_at) / 1000;
    let body = heartbeat_body(
        host,
        uptime_secs,
        device,
        crate::console_contract::advertised(base_url),
    );

    let url = format!("{base_url}{HEARTBEAT_PATH}");
    let request = crate::house_headers::house(state.client.post(&url))
        .header("Authorization", format!("Bearer {bearer}"))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json");
    let Ok(payload) = serde_json::to_string(&body) else {
        return;
    };
    let response = crate::enrollment::managed::attach(request, proof.as_ref())
        .body(payload)
        .timeout(Duration::from_secs(HEARTBEAT_TIMEOUT_SECS))
        .send()
        .await;

    let Ok(response) = response else {
        return;
    };
    let status_code = response.status();
    if status_code == reqwest::StatusCode::FORBIDDEN && proof.is_some() {
        crate::enrollment::managed::refusal(response, proof).await;
        return;
    }
    if status_code == reqwest::StatusCode::UNAUTHORIZED {
        if crate::enrollment::managed::refusal(response, proof).await
            != crate::enrollment::managed::Refusal::UserKeyRejected
        {
            crate::event_hub::publish(
                "global",
                crate::event_kind::EventKind::ConsoleHeartbeatRefused,
                json!({}),
            );
        }
        return;
    }
    if status_code.is_success()
        && crate::console_contract::record_reply(base_url, response.headers())
    {
        wake();
    }
    if status_code.is_success() {
        crate::enrollment::user_key::refresh_device_cert(
            &console,
            crate::enrollment::user_key::device_cert_header(response.headers()),
            state
                .storage
                .bound_identity()
                .map(|binding| binding.subject),
        )
        .await;
    }
    let Ok(raw) = response.text().await else {
        return;
    };
    if crate::heartbeat_device::rejects_credential(status_code.as_u16(), &raw) {
        if crate::heartbeat_device::forget(&console).is_err() {
            tracing::warn!("could not discard the rejected device credential");
        }
        return;
    }
    if !status_code.is_success() {
        return;
    }
    let Some(heartbeat) = DataBody::<HeartbeatResponse>::decode(&raw) else {
        tracing::warn!(
            event = "heartbeat",
            reason = "unexpected_reply",
            "the admin console heartbeat reply did not match the device API contract"
        );
        return;
    };
    if let Some(device) = &heartbeat.device {
        remember_device(&console, device);
    }
    let status = block_status(&heartbeat);
    let properties = status_event(&heartbeat, &status);
    remember_status(Some(
        json!({ "type": crate::event_kind::EventKind::UsageStatusChanged.name(), "properties": properties.clone() }),
    ));
    crate::event_hub::publish(
        "global",
        crate::event_kind::EventKind::UsageStatusChanged,
        properties,
    );
    set_block_state(status);
}

fn registration_backoff() -> &'static Mutex<RegistrationBackoff> {
    static BACKOFF: OnceLock<Mutex<RegistrationBackoff>> = OnceLock::new();
    BACKOFF.get_or_init(|| Mutex::new(RegistrationBackoff::default()))
}

fn device_credential_plan(
    console: &crate::enrollment::console::AdminConsole,
) -> HeartbeatCredential {
    let read = crate::heartbeat_device::load(console);
    if read.is_err() {
        tracing::warn!(
            event = "device_credential",
            reason = "unreadable",
            "the stored device credential could not be read"
        );
    }
    let Ok(mut backoff) = registration_backoff().lock() else {
        return HeartbeatCredential::Skip {
            retry_in: Duration::ZERO,
        };
    };
    let (next, plan) = std::mem::take(&mut *backoff).plan(read, std::time::Instant::now());
    *backoff = next;
    plan
}

fn mark_device_registered() {
    if let Ok(mut backoff) = registration_backoff().lock() {
        *backoff = std::mem::take(&mut *backoff).registered();
    }
}

fn remember_device(console: &crate::enrollment::console::AdminConsole, issued: &IssuedDevice) {
    let Some(device) = crate::heartbeat_device::from_issued(issued) else {
        return;
    };
    if crate::heartbeat_device::save(console, &device).is_err() {
        tracing::warn!(
            event = "device_credential",
            reason = "unstorable",
            "the issued device credential could not be stored"
        );
        return;
    }
    mark_device_registered();
}

fn last_status_slot() -> &'static Mutex<Option<Value>> {
    static LAST_STATUS: OnceLock<Mutex<Option<Value>>> = OnceLock::new();
    LAST_STATUS.get_or_init(|| Mutex::new(None))
}

fn remember_status(payload: Option<Value>) {
    if let Ok(mut guard) = last_status_slot().lock() {
        *guard = payload;
    }
}

pub(crate) fn last_status() -> Option<Value> {
    last_status_slot()
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
}

pub(crate) fn licence_feature(name: &str) -> Option<bool> {
    licence_feature_in(last_status().as_ref(), name)
}

pub(crate) fn licence_feature_in(status: Option<&Value>, name: &str) -> Option<bool> {
    let features = status?
        .pointer("/properties/license/features")?
        .as_object()?;
    Some(features.get(name).and_then(Value::as_bool).unwrap_or(false))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LicenceGrant {
    pub granted: bool,
    pub valid_until_ms: Option<u64>,
}

pub(crate) fn licence_grant(name: &str) -> Option<LicenceGrant> {
    licence_grant_in(last_status().as_ref(), name)
}

pub(crate) fn licence_grant_in(status: Option<&Value>, name: &str) -> Option<LicenceGrant> {
    let granted = licence_feature_in(status, name)?;
    let licence = status?.pointer("/properties/license")?;
    Some(LicenceGrant {
        granted,
        valid_until_ms: licence_valid_until_ms(licence),
    })
}

const LICENCE_VALIDITY_FIELDS: [&str; 2] = ["expiresAt", "gracePeriodUntil"];

fn licence_valid_until_ms(licence: &Value) -> Option<u64> {
    let stated: Vec<Option<u64>> = LICENCE_VALIDITY_FIELDS
        .iter()
        .filter_map(|field| licence.get(*field).filter(|value| !value.is_null()))
        .map(|value| value.as_str().and_then(clock::parse_iso8601_millis))
        .collect();
    if stated.iter().any(Option::is_none) {
        return Some(0);
    }
    stated.into_iter().flatten().max()
}

pub(crate) fn forget_status() {
    remember_status(None);
    replace_block_state(block_state(), BlockState::default());
}

fn status_event(heartbeat: &HeartbeatResponse, status: &BlockState) -> Value {
    json!({
        "blocked": status.blocked,
        "reason": status.reason,
        "blockedUntil": status.until,
        "license": serde_json::to_value(&heartbeat.license).unwrap_or(Value::Null),
    })
}

fn block_status(heartbeat: &HeartbeatResponse) -> BlockState {
    BlockState {
        blocked: heartbeat.blocked,
        reason: heartbeat.blocked_reason.map(usage_reason),
        until: heartbeat.blocked_until.clone(),
    }
}

#[cfg(test)]
#[path = "heartbeat_tests.rs"]
mod tests;
