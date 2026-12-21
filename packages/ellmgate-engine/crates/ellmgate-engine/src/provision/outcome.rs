use std::path::Path;

use ellmgate_engine_api::settings::{LicenseBlockedReason, ProvisioningResult};
use serde_json::Value;

use crate::api_errors::{ApiError, ErrorCode};
use crate::clock;
use crate::enrollment::console::{AdminConsole, InvalidAdminConsole, provisioned_dir};

use super::DEFAULT_OFFLINE_GRACE_HOURS;
use super::write::{config_bound_to, read_config_meta};

pub(super) fn cache_is_fresh(bootstrapped_at_ms: u64, config_ttl_hours: u64, now_ms: u64) -> bool {
    let ttl_hours = if config_ttl_hours > 0 {
        config_ttl_hours
    } else {
        DEFAULT_OFFLINE_GRACE_HOURS
    };
    now_ms < bootstrapped_at_ms.saturating_add(ttl_hours.saturating_mul(3_600_000))
}

fn signed_at(meta: &Value) -> Option<u64> {
    meta.get("bootstrappedAt").and_then(Value::as_u64)
}

pub(super) const CLOCK_SKEW_MS: u64 = 5 * 60_000;

fn clock_went_back(meta: &Value, now_ms: u64) -> bool {
    meta.get(super::write::CLOCK_HIGH_WATER_FIELD)
        .and_then(Value::as_u64)
        .is_some_and(|high_water| now_ms.saturating_add(CLOCK_SKEW_MS) < high_water)
}

fn meta_is_fresh(meta: &Value, now_ms: u64) -> bool {
    if clock_went_back(meta, now_ms) {
        tracing::warn!(
            event = "managed_config",
            outcome = "clock_behind",
            "the device clock is earlier than a time the cached configuration has already seen, so the cache counts as stale"
        );
        return false;
    }
    let config_ttl_hours = meta
        .get("configTtlHours")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    signed_at(meta)
        .is_some_and(|confirmed_at| cache_is_fresh(confirmed_at, config_ttl_hours, now_ms))
}

pub(super) fn cached_meta_is_usable(
    meta: &Value,
    expected_deployment: Option<&str>,
    now_ms: u64,
) -> bool {
    let Some(expected) = expected_deployment else {
        return false;
    };
    config_bound_to(meta, expected) && meta_is_fresh(meta, now_ms)
}

const SIGNED_RECHECK_INTERVAL_MS: u64 = 15 * 60_000;

pub(super) fn allows_conditional_refresh(
    meta: &Value,
    deployment: Option<&str>,
    now_ms: u64,
) -> bool {
    cached_meta_is_usable(meta, deployment, now_ms)
        && signed_at(meta)
            .and_then(|signed_at| now_ms.checked_sub(signed_at))
            .is_some_and(|elapsed| elapsed < SIGNED_RECHECK_INTERVAL_MS)
}

pub(crate) fn cached_config_is_stale_in(dir: &Path, now_ms: u64) -> bool {
    read_config_meta(dir).is_none_or(|meta| !meta_is_fresh(&meta, now_ms))
}

pub(super) fn cached_config_is_fresh(expected_deployment: Option<&str>) -> bool {
    let Some(dir) = provisioned_dir() else {
        return false;
    };
    let now = clock::now_ms();
    let usable = read_config_meta(&dir)
        .is_some_and(|meta| cached_meta_is_usable(&meta, expected_deployment, now));
    if usable && let Err(error) = super::write::record_clock(&dir, now) {
        tracing::warn!(%error, "could not record the latest time the cached configuration was used");
    }
    usable
}

pub(super) fn reason_for_status(status: u16) -> &'static str {
    if status == 401 || status == 403 {
        "unauthorized"
    } else if status == 404 {
        "no-endpoint"
    } else if status == 503 {
        "unavailable"
    } else if status >= 500 {
        "server-error"
    } else {
        "http-error"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProvisionFailure {
    pub(crate) message: String,
    pub(crate) reason: String,
}

pub(crate) type Provisioned = Result<ProvisioningResult, ProvisionFailure>;

impl ProvisionFailure {
    pub(crate) fn code(&self) -> ErrorCode {
        match self.reason.as_str() {
            "unauthenticated" => ErrorCode::NotSignedIn,
            "unauthorized" => ErrorCode::SessionExpired,
            "unreachable" | "timeout" | "unavailable" => ErrorCode::ConsoleUnavailable,
            "no-endpoint" | "server-error" | "http-error" | "invalid-config" => {
                ErrorCode::ConsoleInvalidResponse
            }
            "no-config" | "invalid-enrollment-config" | "invalid-console-url" => {
                ErrorCode::ConsoleNotConfigured
            }
            "invalid-machine-policy" => ErrorCode::MachinePolicyInvalid,
            "deployment-mismatch" => ErrorCode::DeploymentMismatch,
            "device-not-recognised" => ErrorCode::DeviceNotRecognised,
            "trust-changed" => ErrorCode::Conflict,
            "config-format-unsupported" | "engine-update-required" => {
                ErrorCode::EngineUpdateRequired
            }
            "enrollment-revoked" => ErrorCode::EnrollmentRevoked,
            "enrolled-device-required" => ErrorCode::EnrolledDeviceRequired,
            "integrity" => ErrorCode::ConfigUnverified,
            _ => ErrorCode::InternalError,
        }
    }

    pub(crate) fn api_error(&self) -> ApiError {
        let error = ApiError::new(self.code());
        if self.code() == ErrorCode::ConsoleUnavailable {
            error.with_retry_after(CONSOLE_RETRY_AFTER_SECONDS)
        } else {
            error
        }
    }

    pub(crate) fn names_the_console(&self) -> bool {
        matches!(
            self.code(),
            ErrorCode::DeploymentMismatch
                | ErrorCode::DeviceNotRecognised
                | ErrorCode::ConfigUnverified
                | ErrorCode::EnrollmentRevoked
        )
    }

    pub(crate) fn api_error_for(&self, console_host: Option<String>) -> ApiError {
        match console_host {
            Some(host) if self.names_the_console() => self
                .api_error()
                .with_detail("consoleHost", serde_json::Value::String(host)),
            _ => self.api_error(),
        }
    }
}

const CONSOLE_RETRY_AFTER_SECONDS: u64 = 30;

fn count(value: usize) -> u64 {
    u64::try_from(value).unwrap_or(u64::MAX)
}

pub(super) fn provision_success(
    license_blocked_reason: Option<LicenseBlockedReason>,
    approved_models: usize,
    enabled_providers: usize,
) -> Provisioned {
    Ok(ProvisioningResult {
        license_blocked_reason,
        approved_model_count: count(approved_models),
        enabled_provider_count: count(enabled_providers),
        cached: false,
    })
}

pub(super) fn provision_cached() -> Provisioned {
    Ok(ProvisioningResult {
        license_blocked_reason: None,
        approved_model_count: 0,
        enabled_provider_count: 0,
        cached: true,
    })
}

const UNUSABLE_POLICY: &str =
    "The machine enrolment policy on this device cannot be used; ask IT to fix it.";

pub(super) fn resolution_failure(error: &anyhow::Error) -> Provisioned {
    if crate::config_trust::is_policy_unusable(error) {
        provision_failure(UNUSABLE_POLICY, "invalid-machine-policy")
    } else {
        provision_failure(super::UNREADABLE_ANCHOR, "integrity")
    }
}

pub(super) fn blocked_failure(blocked: crate::enrollment::managed::Blocked) -> Provisioned {
    let (message, reason) = crate::enrollment::managed::blocked_message(blocked);
    provision_failure(message, reason)
}

pub(super) fn provision_failure(error: &str, reason: &str) -> Provisioned {
    Err(ProvisionFailure {
        message: error.to_string(),
        reason: reason.to_string(),
    })
}

pub(super) fn configured_console(
    resolved: Result<Option<AdminConsole>, InvalidAdminConsole>,
) -> Result<AdminConsole, Provisioned> {
    match resolved {
        Ok(Some(console)) => Ok(console),
        Ok(None) => Err(provision_failure(
            "No admin console is configured for this agent.",
            "no-config",
        )),
        Err(error @ InvalidAdminConsole::EnrollmentConfig) => Err(provision_failure(
            &error.to_string(),
            "invalid-enrollment-config",
        )),
        Err(error) => Err(provision_failure(&error.to_string(), "invalid-console-url")),
    }
}

pub(super) fn keeps_cached_config(reason: &str) -> bool {
    matches!(reason, "unreachable" | "timeout" | "unavailable")
}

pub(super) fn finish_with_reason(
    error: &str,
    reason: &str,
    expected_deployment: Option<&str>,
) -> Provisioned {
    if keeps_cached_config(reason) && cached_config_is_fresh(expected_deployment) {
        return provision_cached();
    }
    provision_failure(error, reason)
}

pub(super) fn provision_counts(data: &Value) -> (Option<LicenseBlockedReason>, usize, usize) {
    let config = data.get("config");
    let license_blocked_reason = config
        .and_then(|entry| entry.get("licenseBlockedReason"))
        .cloned()
        .and_then(|value| serde_json::from_value(value).ok());
    let approved_models = config
        .and_then(|entry| entry.get("approvedModels"))
        .and_then(Value::as_array)
        .map(|entries| entries.len())
        .unwrap_or(0);
    let enabled_providers = config
        .and_then(|entry| entry.get("enabledProviders"))
        .and_then(Value::as_array)
        .map(|entries| entries.len())
        .unwrap_or(0);
    (license_blocked_reason, approved_models, enabled_providers)
}

#[cfg(test)]
#[path = "outcome_tests.rs"]
mod tests;
