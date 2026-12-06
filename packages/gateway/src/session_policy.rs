use std::time::Duration;

use tracing::warn;

pub(crate) use crate::auth::CLOCK_SKEW_SECONDS;
use crate::error::{GatewayError, TokenRejection};

pub const DEFAULT_ABSOLUTE_TIMEOUT_HOURS: u32 = 24;
pub const MAX_ABSOLUTE_TIMEOUT_HOURS: u32 = 720;
const SECONDS_PER_HOUR: u64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AbsoluteTimeoutOutOfRange;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionPolicy {
    absolute: Option<Duration>,
}

impl Default for SessionPolicy {
    fn default() -> Self {
        Self::from_hours(None)
    }
}

impl SessionPolicy {
    #[must_use]
    pub fn from_hours(hours: Option<u32>) -> Self {
        let hours = hours.unwrap_or(DEFAULT_ABSOLUTE_TIMEOUT_HOURS);
        let absolute =
            (hours > 0).then(|| Duration::from_secs(u64::from(hours) * SECONDS_PER_HOUR));
        Self { absolute }
    }

    pub fn validated_hours(hours: u32) -> Result<Self, AbsoluteTimeoutOutOfRange> {
        if hours > MAX_ABSOLUTE_TIMEOUT_HOURS {
            return Err(AbsoluteTimeoutOutOfRange);
        }
        Ok(Self::from_hours(Some(hours)))
    }

    #[must_use]
    pub fn absolute(&self) -> Option<Duration> {
        self.absolute
    }

    pub fn evaluate(
        &self,
        auth_time: Option<i64>,
        require_auth_time: bool,
        now: i64,
    ) -> Result<(), GatewayError> {
        let Some(absolute) = self.absolute else {
            return Ok(());
        };
        let Some(authenticated_at) = auth_time else {
            if require_auth_time {
                return Err(GatewayError::TokenRejected(
                    TokenRejection::ReauthenticationRequired,
                ));
            }
            return Ok(());
        };
        let skew = i64::try_from(CLOCK_SKEW_SECONDS).unwrap_or(i64::MAX);
        if authenticated_at > now.saturating_add(skew) {
            warn!("request rejected: bearer auth_time is ahead of the gateway clock");
            return Err(GatewayError::Unauthenticated);
        }
        let limit = i64::try_from(absolute.as_secs())
            .unwrap_or(i64::MAX)
            .saturating_add(skew);
        if now.saturating_sub(authenticated_at) > limit {
            return Err(GatewayError::TokenRejected(TokenRejection::SessionExpired));
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "session_policy_tests.rs"]
mod tests;
