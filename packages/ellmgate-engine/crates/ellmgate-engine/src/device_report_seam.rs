use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ellmgate_engine_api::device_report::DeviceReport;
use serde_json::Value;

use crate::enrollment::console::{ConsoleConsumer, resolve_admin_console_for};
use crate::enrollment::managed::RevocationState;
use crate::enrollment::protocol::ProofPurpose;
use crate::enrollment::proved::{ProvedReply, send_proved};
use crate::log_export_seam::{BlockedFuture, RuntimeBlocked};

pub const DEVICE_REPORT_PATH_PREFIX: &str = "/api/v1/device/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BODY_BYTES: usize = 262_144;
const MAX_IDEMPOTENCY_KEY_LEN: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceReportRequest {
    pub path: String,
    pub idempotency_key: String,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceReportReply {
    Answered {
        status: u16,
        retry_after: Option<Duration>,
    },
    Refused(u16),
    Unreachable,
    Invalid,
}

pub type DeviceReportFuture = Pin<Box<dyn Future<Output = DeviceReportReply> + Send + 'static>>;
pub type DeviceReportPost = Arc<dyn Fn(DeviceReportRequest) -> DeviceReportFuture + Send + Sync>;

#[derive(Clone)]
pub struct DeviceReportContext {
    pub post: DeviceReportPost,
    pub managed_section: fn(&str) -> Option<Value>,
    pub enrollment_blocked: RuntimeBlocked,
    pub state_dir: PathBuf,
    pub hostname: String,
}

pub trait DeviceReportHooks: Send + Sync {
    fn start(&self, context: &DeviceReportContext);
    fn reports(&self) -> Vec<DeviceReport>;
}

pub struct CommunityDeviceReportHooks;

impl DeviceReportHooks for CommunityDeviceReportHooks {
    fn start(&self, _context: &DeviceReportContext) {}

    fn reports(&self) -> Vec<DeviceReport> {
        Vec::new()
    }
}

#[must_use]
pub fn acceptable(request: &DeviceReportRequest) -> bool {
    let path_ok = request
        .path
        .strip_prefix(DEVICE_REPORT_PATH_PREFIX)
        .is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '/')
                && !rest.contains("//")
                && !rest.starts_with('/')
                && !rest.ends_with('/')
        });
    let key_ok = !request.idempotency_key.is_empty()
        && request.idempotency_key.len() <= MAX_IDEMPOTENCY_KEY_LEN
        && request
            .idempotency_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-');
    path_ok && key_ok && request.body.len() <= MAX_BODY_BYTES
}

fn post_report(client: reqwest::Client) -> DeviceReportPost {
    Arc::new(move |request: DeviceReportRequest| {
        let client = client.clone();
        Box::pin(async move { send(client, request).await })
    })
}

async fn send(client: reqwest::Client, request: DeviceReportRequest) -> DeviceReportReply {
    if !acceptable(&request) {
        return DeviceReportReply::Invalid;
    }
    let Ok(Some(console)) = resolve_admin_console_for(ConsoleConsumer::Audit) else {
        return DeviceReportReply::Unreachable;
    };
    let Some(bearer) = crate::provision::read_bearer() else {
        return DeviceReportReply::Unreachable;
    };
    let builder = client
        .post(format!("{}{}", console.url(), request.path))
        .header("Authorization", format!("Bearer {bearer}"))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", request.idempotency_key)
        .body(request.body)
        .timeout(REQUEST_TIMEOUT);
    match send_proved(&console, ProofPurpose::Audit, &bearer, builder).await {
        Some(ProvedReply::Answered(response)) => DeviceReportReply::Answered {
            status: response.status().as_u16(),
            retry_after: retry_after(response.headers()),
        },
        Some(ProvedReply::Refused(status)) => DeviceReportReply::Refused(status),
        None => DeviceReportReply::Unreachable,
    }
}

fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<Duration> {
    let now = crate::clock::now_ms() / 1_000;
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| crate::enrollment::client::parse_retry_after(value, now))
        .map(Duration::from_secs)
}

fn reports_blocked() -> BlockedFuture {
    Box::pin(async {
        match resolve_admin_console_for(ConsoleConsumer::Audit)
            .ok()
            .flatten()
        {
            Some(console) => {
                crate::enrollment::managed::revocation_state(&console).await
                    != RevocationState::Clear
            }
            None => true,
        }
    })
}

pub(crate) fn context(client: reqwest::Client) -> DeviceReportContext {
    DeviceReportContext {
        post: post_report(client),
        managed_section: crate::config_get::managed_only_section,
        enrollment_blocked: Arc::new(reports_blocked),
        state_dir: crate::config::state_dir().join("device-reports"),
        hostname: crate::host_identity::resolve_hostname(),
    }
}

static COMMUNITY: CommunityDeviceReportHooks = CommunityDeviceReportHooks;
static HOOKS: OnceLock<&'static dyn DeviceReportHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn DeviceReportHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

pub fn hooks() -> &'static dyn DeviceReportHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "device_report_seam_tests.rs"]
mod tests;
