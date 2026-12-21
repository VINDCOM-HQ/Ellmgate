use super::{Reply, SendOutcome};

const MAX_LOGGED_CODE_LEN: usize = 64;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Drops {
    pub client_quota: u64,
    pub queue_bound: u64,
    pub console_rejected: u64,
}

impl Drops {
    pub(crate) fn total(&self) -> u64 {
        self.client_quota
            .saturating_add(self.queue_bound)
            .saturating_add(self.console_rejected)
    }

    pub(crate) fn merged(self, other: Self) -> Self {
        Self {
            client_quota: self.client_quota.saturating_add(other.client_quota),
            queue_bound: self.queue_bound.saturating_add(other.queue_bound),
            console_rejected: self.console_rejected.saturating_add(other.console_rejected),
        }
    }

    pub(crate) fn rejected(count: u64) -> Self {
        Self {
            console_rejected: count,
            ..Self::default()
        }
    }

    pub(crate) fn log(&self) {
        if self.client_quota > 0 {
            tracing::warn!(
                dropped = self.client_quota,
                cause = "client_quota",
                "client audit records (sign-in, integrity and sandbox records) exceeded their share of the audit upload queue; the oldest were discarded and tool-call decisions were kept"
            );
        }
        if self.queue_bound > 0 {
            tracing::warn!(
                dropped = self.queue_bound,
                cause = "queue_bound",
                "the audit upload queue reached its bound; the oldest records were discarded, routine tool records first"
            );
        }
        if self.console_rejected > 0 {
            tracing::warn!(
                dropped = self.console_rejected,
                cause = "console_rejected",
                "the admin console rejected audit records it can never accept; they were discarded"
            );
        }
    }
}

pub(crate) const fn outcome_name(outcome: SendOutcome) -> &'static str {
    match outcome {
        SendOutcome::Delivered => "delivered",
        SendOutcome::Retry(_) => "retry",
        SendOutcome::TokenExpired => "token_expired",
        SendOutcome::Refused => "refused",
        SendOutcome::Split => "split",
        SendOutcome::Rejected => "rejected",
    }
}

fn loggable_code(code: &str) -> &str {
    let plain = !code.is_empty()
        && code.len() <= MAX_LOGGED_CODE_LEN
        && code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if plain { code } else { "unrecognised" }
}

pub(crate) fn log_undelivered(reply: Option<&Reply>, outcome: SendOutcome, events: usize) {
    if outcome == SendOutcome::Delivered {
        return;
    }
    let status = reply.map_or(0, |reply| reply.status);
    let code = reply
        .and_then(|reply| super::send::error_code(&reply.body))
        .unwrap_or_default();
    tracing::warn!(
        outcome = outcome_name(outcome),
        status,
        code = if code.is_empty() {
            "none"
        } else {
            loggable_code(&code)
        },
        events,
        "the admin console did not accept an audit batch"
    );
}

#[cfg(test)]
#[path = "drops_tests.rs"]
mod tests;
