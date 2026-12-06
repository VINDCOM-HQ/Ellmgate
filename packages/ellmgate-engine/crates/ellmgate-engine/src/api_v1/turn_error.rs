use ellmgate_engine_api::message::{ModelSuggestion, TurnError, TurnRefusalDetails};
use ellmgate_engine_api::turn_error::{
    DeviceKeyErrorDetails, LicenseBlockDetails, ProviderErrorDetails, QuotaErrorDetails,
    TurnErrorCode, TurnErrorDetails, TurnQuotaLimit, UpstreamErrorDetails,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

pub(crate) const TURN_FAILED_MESSAGE: &str = "The turn failed. Please try again.";
pub(crate) const LICENSE_BLOCKED_ERROR_NAME: &str = "LicenseBlocked";

fn data_text(data: &Value, key: &str) -> Option<String> {
    data.get(key).and_then(Value::as_str).map(str::to_string)
}

fn typed<T: DeserializeOwned>(data: &Value, key: &str) -> Option<T> {
    serde_json::from_value(data.get(key)?.clone()).ok()
}

fn suggestions(data: &Value) -> Option<TurnErrorDetails> {
    let items = data.get("suggestions")?.as_array()?;
    let suggestions = items
        .iter()
        .filter_map(|item| {
            Some(ModelSuggestion {
                provider_id: item.get("providerId")?.as_str()?.to_string(),
                model_id: item.get("modelId")?.as_str()?.to_string(),
            })
        })
        .collect();
    Some(TurnErrorDetails::Refusal(TurnRefusalDetails {
        suggestions,
    }))
}

fn quota(data: &Value) -> Option<TurnErrorDetails> {
    let limit: TurnQuotaLimit = typed(data, "limit")?;
    Some(TurnErrorDetails::Quota(QuotaErrorDetails {
        limit,
        retry_after_seconds: data.get("retryAfterSeconds").and_then(Value::as_u64),
    }))
}

fn provider(data: &Value) -> Option<TurnErrorDetails> {
    let provider_id = data_text(data, "providerId")?;
    Some(TurnErrorDetails::Provider(ProviderErrorDetails {
        provider_id,
    }))
}

fn upstream(data: &Value) -> Option<TurnErrorDetails> {
    let status = u16::try_from(data.get("statusCode")?.as_u64()?).ok()?;
    Some(TurnErrorDetails::Upstream(UpstreamErrorDetails {
        upstream_status: status,
    }))
}

fn device_key(data: &Value) -> Option<TurnErrorDetails> {
    Some(TurnErrorDetails::DeviceKey(DeviceKeyErrorDetails {
        reason: typed(data, "reason")?,
    }))
}

fn license(data: &Value) -> Option<TurnErrorDetails> {
    Some(TurnErrorDetails::License(LicenseBlockDetails {
        reason: typed(data, "reason")?,
    }))
}

fn named_code(name: &str, data: &Value) -> TurnErrorCode {
    match name {
        crate::gateway_failure::SESSION_EXPIRED_ERROR_NAME if data.get("providerId").is_some() => {
            TurnErrorCode::ProviderAuthFailed
        }
        crate::gateway_failure::SESSION_EXPIRED_ERROR_NAME => TurnErrorCode::SessionExpired,
        crate::gateway_failure::SIGN_IN_UNTRUSTED_ERROR_NAME => TurnErrorCode::SignInUntrusted,
        crate::gateway_failure::DEVICE_PROOF_INVALID_ERROR_NAME => {
            TurnErrorCode::DeviceProofInvalid
        }
        crate::turn_gate::TURN_CANCELLED_ERROR_NAME => TurnErrorCode::Cancelled,
        crate::turn_gate::OUTPUT_LIMIT_ERROR_NAME => TurnErrorCode::OutputLimitReached,
        crate::gateway_failure::GATEWAY_REQUEST_FAILED_ERROR_NAME => TurnErrorCode::UpstreamError,
        crate::turn_gate::MODEL_NOT_AVAILABLE_ERROR_NAME => TurnErrorCode::ModelNotAvailable,
        crate::turn_gate::CONFIG_PENDING_ERROR_NAME => TurnErrorCode::ConfigPending,
        crate::turn_gate::CONFIG_OFFLINE_EXPIRED_ERROR_NAME => TurnErrorCode::ConfigOfflineExpired,
        crate::turn_gate::DEVICE_KEY_UNAVAILABLE_ERROR_NAME => TurnErrorCode::DeviceKeyUnavailable,
        crate::quota_error::ERROR_NAME => TurnErrorCode::QuotaExceeded,
        crate::quota_error::SUSPENDED_ERROR_NAME => TurnErrorCode::AccountSuspended,
        crate::compaction::CONTEXT_LIMIT_ERROR_NAME => TurnErrorCode::ContextLengthExceeded,
        LICENSE_BLOCKED_ERROR_NAME => TurnErrorCode::LicenseBlocked,
        "DlpBlocked" => TurnErrorCode::DlpBlocked,
        _ => TurnErrorCode::TurnFailed,
    }
}

fn code_of(name: &str, data: &Value) -> TurnErrorCode {
    data_text(data, "code")
        .and_then(|code| TurnErrorCode::parse(&code))
        .unwrap_or_else(|| named_code(name, data))
}

fn details_for(code: TurnErrorCode, data: &Value) -> Option<TurnErrorDetails> {
    match code {
        TurnErrorCode::ModelNotAvailable => suggestions(data),
        TurnErrorCode::QuotaExceeded => quota(data),
        TurnErrorCode::ProviderAuthFailed => provider(data),
        TurnErrorCode::UpstreamError => upstream(data),
        TurnErrorCode::DeviceKeyUnavailable => device_key(data),
        TurnErrorCode::LicenseBlocked => license(data),
        _ => None,
    }
}

pub(crate) const fn is_policy_refusal(code: TurnErrorCode) -> bool {
    matches!(
        code,
        TurnErrorCode::DlpBlocked
            | TurnErrorCode::AdvisorBlocked
            | TurnErrorCode::AdvisorUnavailable
            | TurnErrorCode::ToolNotAllowed
    )
}

pub(crate) const fn is_usage_refusal(code: TurnErrorCode) -> bool {
    matches!(
        code,
        TurnErrorCode::QuotaExceeded
            | TurnErrorCode::BudgetExceeded
            | TurnErrorCode::RateLimited
            | TurnErrorCode::AccountSuspended
            | TurnErrorCode::UserDisabled
    )
}

fn retryable_for(code: TurnErrorCode, data: &Value) -> Option<bool> {
    match code {
        TurnErrorCode::ContextLengthExceeded | TurnErrorCode::LicenseBlocked => Some(false),
        code if is_usage_refusal(code) || is_policy_refusal(code) => Some(false),
        TurnErrorCode::UpstreamError => data.get("isRetryable").and_then(Value::as_bool),
        _ => None,
    }
}

fn message_for(code: TurnErrorCode, data: &Value) -> String {
    match code {
        TurnErrorCode::TurnFailed => TURN_FAILED_MESSAGE.to_string(),
        _ => data_text(data, "message").unwrap_or_else(|| TURN_FAILED_MESSAGE.to_string()),
    }
}

pub(crate) fn from_internal(error: &Value) -> TurnError {
    let name = error
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let data = error.get("data").cloned().unwrap_or_else(|| json!({}));
    let code = code_of(name, &data);
    TurnError {
        code,
        message: message_for(code, &data),
        retryable: retryable_for(code, &data),
        details: details_for(code, &data),
    }
}

pub(crate) fn coded_failure(code: TurnErrorCode, message: &str) -> Value {
    json!({ "name": "TurnFailed", "data": { "message": message, "code": code.as_str() } })
}

pub(crate) fn stream_failure(code: Option<TurnErrorCode>, message: &str, directory: &str) -> Value {
    match code {
        Some(TurnErrorCode::ContextLengthExceeded) => crate::compaction::overflow_error(
            crate::compaction::compaction_auto_enabled(directory),
            crate::config_get::compaction_auto_disabled_by_organisation(),
        ),
        other => coded_failure(other.unwrap_or(TurnErrorCode::TurnFailed), message),
    }
}

pub(crate) fn license_blocked(
    reason: Option<ellmgate_engine_api::event_data::UsageBlockedReason>,
) -> Value {
    let message = crate::heartbeat::blocked_text(reason);
    match reason {
        Some(reason) => json!({
            "name": LICENSE_BLOCKED_ERROR_NAME,
            "data": { "message": message, "reason": reason },
        }),
        None => json!({ "name": LICENSE_BLOCKED_ERROR_NAME, "data": { "message": message } }),
    }
}

#[cfg(test)]
#[path = "turn_error_tests.rs"]
mod tests;
