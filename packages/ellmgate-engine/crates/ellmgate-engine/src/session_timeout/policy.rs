use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::record::Assurance;

pub(crate) const DEFAULT_IDLE_MINUTES: u64 = 60;
pub(crate) const DEFAULT_ABSOLUTE_HOURS: u64 = 24;
pub(crate) const MIN_IDLE_MINUTES: u64 = 1;
pub(crate) const MAX_IDLE_MINUTES: u64 = 480;
pub(crate) const MIN_ABSOLUTE_HOURS: u64 = 1;
pub(crate) const MAX_ABSOLUTE_HOURS: u64 = 720;
const IDLE_FIELD: &str = "agentIdleTimeoutMinutes";
const ABSOLUTE_FIELD: &str = "agentAbsoluteTimeoutHours";
const STORED_POLICY_VERSION: u8 = 1;
const MINUTE_MS: u64 = 60 * 1000;
const HOUR_MS: u64 = 60 * MINUTE_MS;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct SessionPolicy {
    idle_minutes: u64,
    absolute_hours: u64,
}

impl Default for SessionPolicy {
    fn default() -> Self {
        Self {
            idle_minutes: DEFAULT_IDLE_MINUTES,
            absolute_hours: DEFAULT_ABSOLUTE_HOURS,
        }
    }
}

#[derive(Clone, Copy)]
struct Range {
    min: u64,
    max: u64,
    default: u64,
}

const IDLE_RANGE: Range = Range {
    min: MIN_IDLE_MINUTES,
    max: MAX_IDLE_MINUTES,
    default: DEFAULT_IDLE_MINUTES,
};

const ABSOLUTE_RANGE: Range = Range {
    min: MIN_ABSOLUTE_HOURS,
    max: MAX_ABSOLUTE_HOURS,
    default: DEFAULT_ABSOLUTE_HOURS,
};

impl Range {
    fn contains(self, value: u64) -> bool {
        (self.min..=self.max).contains(&value)
    }

    fn or_default(self, value: u64) -> u64 {
        if self.contains(value) {
            value
        } else {
            self.default
        }
    }
}

fn bounded(tenant: Option<&Value>, field: &str, range: Range) -> u64 {
    let default = range.default;
    let Some(value) = tenant.and_then(|tenant| tenant.get(field)) else {
        return default;
    };
    match value.as_u64() {
        Some(number) if range.contains(number) => number,
        _ if value.is_null() => default,
        _ => {
            tracing::warn!(
                event = "session_timeout_policy",
                outcome = "defaulted",
                field,
                "a session timeout from the admin console is not a whole number in range; the console default applies"
            );
            default
        }
    }
}

impl SessionPolicy {
    pub(crate) fn from_tenant(tenant: Option<&Value>) -> Self {
        Self {
            idle_minutes: bounded(tenant, IDLE_FIELD, IDLE_RANGE),
            absolute_hours: bounded(tenant, ABSOLUTE_FIELD, ABSOLUTE_RANGE),
        }
    }

    pub(crate) fn from_config(timeouts: ellmgate_engine_config::SessionTimeouts) -> Self {
        Self::from_tenant(Some(&serde_json::json!({
            IDLE_FIELD: timeouts.agent_idle_timeout_minutes,
            ABSOLUTE_FIELD: timeouts.agent_absolute_timeout_hours,
        })))
    }

    pub(crate) fn idle_ms(&self) -> u64 {
        self.idle_minutes.saturating_mul(MINUTE_MS)
    }

    pub(crate) fn absolute_ms(&self) -> u64 {
        self.absolute_hours.saturating_mul(HOUR_MS)
    }

    pub(crate) fn idle_minutes(&self) -> u64 {
        self.idle_minutes
    }

    pub(crate) fn absolute_hours(&self) -> u64 {
        self.absolute_hours
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct StoredPolicy {
    v: u8,
    deployment_id: String,
    idle_minutes: u64,
    absolute_hours: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deployment_assurance: Option<Assurance>,
}

impl StoredPolicy {
    pub(crate) fn new(
        deployment_id: &str,
        policy: SessionPolicy,
        deployment_assurance: Option<Assurance>,
    ) -> Self {
        Self {
            v: STORED_POLICY_VERSION,
            deployment_id: deployment_id.to_string(),
            idle_minutes: policy.idle_minutes,
            absolute_hours: policy.absolute_hours,
            deployment_assurance,
        }
    }

    pub(crate) fn deployment_assurance(&self) -> Option<Assurance> {
        self.deployment_assurance
    }

    pub(crate) fn usable_for(&self, bound_deployment: Option<&str>) -> Option<SessionPolicy> {
        let valid = self.v == STORED_POLICY_VERSION
            && self.idle_minutes <= MAX_IDLE_MINUTES
            && self.absolute_hours <= MAX_ABSOLUTE_HOURS
            && bound_deployment.is_none_or(|bound| bound == self.deployment_id);
        valid.then_some(SessionPolicy {
            idle_minutes: IDLE_RANGE.or_default(self.idle_minutes),
            absolute_hours: ABSOLUTE_RANGE.or_default(self.absolute_hours),
        })
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
