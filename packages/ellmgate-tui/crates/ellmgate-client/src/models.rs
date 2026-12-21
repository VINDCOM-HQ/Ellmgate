use ellmgate_engine_api::settings::{LicenseBlockedReason, ProvisioningResult};

use crate::EngineError;
use crate::session_expiry::SessionExpired;

pub struct McpReply<T> {
    pub status: u16,
    pub error_code: Option<String>,
    pub data: Option<T>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProvisionOutcome {
    Ok { models: u64, providers: u64 },
    Cached,
    LicenseBlocked { message: String },
    NoModels { message: String },
    Failed { reason: String, message: String },
    EngineUpdateRequired,
}

fn license_blocked_text(reason: LicenseBlockedReason) -> &'static str {
    match reason {
        LicenseBlockedReason::LicenseNotActivated => {
            "This deployment is not activated. An administrator must activate a licence in the Admin Console."
        }
        LicenseBlockedReason::LicenseExpired => {
            "This deployment's licence has expired. An administrator must renew it in the Admin Console."
        }
        LicenseBlockedReason::LicenseSuspended => {
            "This deployment's licence is suspended. Contact your administrator."
        }
        LicenseBlockedReason::LicenseRevoked => {
            "This deployment's licence was revoked. Contact your administrator."
        }
    }
}
const NO_MODELS: &str = "No AI models are configured for your account. Contact your administrator.";

impl ProvisionOutcome {
    pub fn from_result(result: ProvisioningResult) -> Self {
        if result.cached {
            return Self::Cached;
        }
        if let Some(reason) = result.license_blocked_reason {
            return Self::LicenseBlocked {
                message: String::from(license_blocked_text(reason)),
            };
        }
        if result.approved_model_count == 0 {
            return Self::NoModels {
                message: String::from(NO_MODELS),
            };
        }
        Self::Ok {
            models: result.approved_model_count,
            providers: result.enabled_provider_count,
        }
    }

    pub fn from_refusal(error: &anyhow::Error) -> Option<Self> {
        if crate::is_engine_update_required(error) {
            return Some(Self::EngineUpdateRequired);
        }
        if let Some(expired) = error.downcast_ref::<SessionExpired>() {
            return Some(Self::Failed {
                reason: String::from(SESSION_EXPIRED_CODE),
                message: expired.to_string(),
            });
        }
        let refused = error.downcast_ref::<EngineError>()?;
        (refused.status != 0).then(|| Self::Failed {
            reason: refused.code.clone(),
            message: crate::session_bearer::enrolment_refusal_text(refused)
                .unwrap_or_else(|| refused.message.clone()),
        })
    }

    pub fn needs_sign_in(&self) -> bool {
        matches!(self, Self::Failed { reason, .. } if SIGN_IN_CODES.contains(&reason.as_str()))
    }
}

const SESSION_EXPIRED_CODE: &str = "session_expired";
const SIGN_IN_CODES: [&str; 2] = [SESSION_EXPIRED_CODE, "not_signed_in"];

pub(crate) fn provision_outcome(
    result: anyhow::Result<ProvisioningResult>,
) -> anyhow::Result<ProvisionOutcome> {
    match result {
        Ok(result) => Ok(ProvisionOutcome::from_result(result)),
        Err(error) => ProvisionOutcome::from_refusal(&error).ok_or(error),
    }
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
