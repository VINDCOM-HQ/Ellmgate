use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::policy::SessionPolicy;

const RECORD_VERSION: u8 = 1;
const DIGEST_HEX_LEN: usize = 64;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExpiryReason {
    Idle,
    Absolute,
}

impl ExpiryReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Absolute => "absolute",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum EndReason {
    Idle,
    Absolute,
    SignedOut,
}

impl EndReason {
    pub(crate) fn expiry(self) -> Option<ExpiryReason> {
        match self {
            Self::Idle => Some(ExpiryReason::Idle),
            Self::Absolute => Some(ExpiryReason::Absolute),
            Self::SignedOut => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Assurance {
    #[default]
    IdpAuthTime,
    EngineTracked,
}

impl Assurance {
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "idp_auth_time" => Some(Self::IdpAuthTime),
            "engine_tracked" => Some(Self::EngineTracked),
            _ => None,
        }
    }

    pub(crate) fn to_api(self) -> ellmgate_engine_api::enrollment::SessionAssurance {
        match self {
            Self::IdpAuthTime => ellmgate_engine_api::enrollment::SessionAssurance::IdpAuthTime,
            Self::EngineTracked => ellmgate_engine_api::enrollment::SessionAssurance::EngineTracked,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Deployment {
    pub(crate) verified: bool,
    pub(crate) idp_auth_time: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Presented {
    pub(crate) auth_time_ms: Option<u64>,
    pub(crate) issued_at_ms: Option<u64>,
    pub(crate) interactive: bool,
}

impl From<ExpiryReason> for EndReason {
    fn from(reason: ExpiryReason) -> Self {
        match reason {
            ExpiryReason::Idle => Self::Idle,
            ExpiryReason::Absolute => Self::Absolute,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Ended {
    pub(crate) at_ms: u64,
    pub(crate) reason: EndReason,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SessionRecord {
    pub(crate) v: u8,
    pub(crate) principal: String,
    pub(crate) authenticated_at_ms: u64,
    pub(crate) last_activity_at_ms: u64,
    pub(crate) assurance: Assurance,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) ended: Option<Ended>,
}

fn is_digest(value: &str) -> bool {
    value.len() == DIGEST_HEX_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl SessionRecord {
    pub(crate) fn is_valid(&self) -> bool {
        self.v == RECORD_VERSION
            && is_digest(&self.principal)
            && self.last_activity_at_ms >= self.authenticated_at_ms
    }

    fn started(
        principal: &str,
        authenticated_at_ms: u64,
        assurance: Assurance,
        now_ms: u64,
    ) -> Self {
        let authenticated_at_ms = authenticated_at_ms.min(now_ms);
        Self {
            v: RECORD_VERSION,
            principal: principal.to_string(),
            authenticated_at_ms,
            last_activity_at_ms: now_ms,
            assurance,
            ended: None,
        }
    }

    pub(crate) fn unreadable(principal: &str, now_ms: u64) -> Self {
        Self {
            ended: Some(Ended {
                at_ms: now_ms,
                reason: EndReason::Absolute,
            }),
            ..Self::started(principal, now_ms, Assurance::EngineTracked, now_ms)
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum SignIn {
    Started(SessionRecord),
    Continued(SessionRecord),
    Refused {
        record: SessionRecord,
        reason: ExpiryReason,
    },
    ReauthenticationRequired,
}

pub(crate) fn principal(deployment: &str, subject: &str) -> String {
    let mut hasher = Sha256::new();
    for part in [deployment, subject] {
        hasher.update((part.len() as u64).to_be_bytes());
        hasher.update(part.as_bytes());
    }
    hex::encode(hasher.finalize())
}

fn elapsed(since_ms: u64, now_ms: u64) -> u64 {
    now_ms.saturating_sub(since_ms)
}

pub(crate) fn expiry(
    record: &SessionRecord,
    policy: &SessionPolicy,
    now_ms: u64,
) -> Option<ExpiryReason> {
    if record.ended.is_some() {
        return None;
    }
    let absolute = elapsed(record.authenticated_at_ms, now_ms) >= policy.absolute_ms();
    if absolute {
        return Some(ExpiryReason::Absolute);
    }
    let idle = elapsed(record.last_activity_at_ms, now_ms) >= policy.idle_ms();
    idle.then_some(ExpiryReason::Idle)
}

pub(crate) fn touch(record: &SessionRecord, now_ms: u64) -> SessionRecord {
    if record.ended.is_some() || now_ms <= record.last_activity_at_ms {
        return record.clone();
    }
    SessionRecord {
        last_activity_at_ms: now_ms,
        ..record.clone()
    }
}

pub(crate) fn end(record: &SessionRecord, reason: EndReason, now_ms: u64) -> SessionRecord {
    SessionRecord {
        ended: Some(Ended {
            at_ms: now_ms,
            reason,
        }),
        ..record.clone()
    }
}

fn checked(live: SessionRecord, started: bool, policy: &SessionPolicy, now_ms: u64) -> SignIn {
    match expiry(&live, policy, now_ms) {
        Some(reason) => SignIn::Refused {
            record: end(&live, reason.into(), now_ms),
            reason,
        },
        None if started => SignIn::Started(live),
        None => SignIn::Continued(live),
    }
}

fn start(
    principal: &str,
    authenticated_at_ms: u64,
    assurance: Assurance,
    policy: &SessionPolicy,
    now_ms: u64,
) -> SignIn {
    checked(
        SessionRecord::started(principal, authenticated_at_ms, assurance, now_ms),
        true,
        policy,
        now_ms,
    )
}

fn tracked(principal: &str, policy: &SessionPolicy, now_ms: u64) -> SignIn {
    start(principal, now_ms, Assurance::EngineTracked, policy, now_ms)
}

fn resume(record: &SessionRecord, policy: &SessionPolicy, now_ms: u64) -> SignIn {
    let live = SessionRecord {
        ended: None,
        ..record.clone()
    };
    checked(live, false, policy, now_ms)
}

fn refused(record: &SessionRecord, reason: ExpiryReason) -> SignIn {
    SignIn::Refused {
        record: record.clone(),
        reason,
    }
}

fn with_auth_time(
    record: &SessionRecord,
    auth_ms: u64,
    policy: &SessionPolicy,
    now_ms: u64,
) -> SignIn {
    let principal = record.principal.as_str();
    let authenticated = |auth_ms| start(principal, auth_ms, Assurance::IdpAuthTime, policy, now_ms);
    let later =
        record.assurance == Assurance::EngineTracked || auth_ms > record.authenticated_at_ms;
    let Some(ended) = record.ended else {
        return if later {
            authenticated(auth_ms)
        } else {
            resume(record, policy, now_ms)
        };
    };
    match ended.reason.expiry() {
        None if later => authenticated(auth_ms),
        None => resume(record, policy, now_ms),
        Some(_) if auth_ms > ended.at_ms => authenticated(auth_ms),
        Some(reason) => refused(record, reason),
    }
}

fn without_auth_time(
    record: Option<&SessionRecord>,
    principal: &str,
    interactive: bool,
    policy: &SessionPolicy,
    deployment: Deployment,
    now_ms: u64,
) -> SignIn {
    let interactive = interactive && !deployment.idp_auth_time;
    let Some(record) = record else {
        return if !deployment.verified || interactive {
            tracked(principal, policy, now_ms)
        } else {
            SignIn::ReauthenticationRequired
        };
    };
    let Some(ended) = record.ended else {
        return resume(record, policy, now_ms);
    };
    match ended.reason.expiry() {
        None if interactive => tracked(principal, policy, now_ms),
        None => resume(record, policy, now_ms),
        Some(_) if interactive => tracked(principal, policy, now_ms),
        Some(reason) => refused(record, reason),
    }
}

pub(crate) fn sign_in(
    existing: Option<&SessionRecord>,
    principal: &str,
    presented: Presented,
    policy: &SessionPolicy,
    deployment: Deployment,
    now_ms: u64,
) -> SignIn {
    let record = existing.filter(|record| record.principal == principal);
    let interactive = presented.interactive;
    match (presented.auth_time_ms, record) {
        (None, record) => {
            without_auth_time(record, principal, interactive, policy, deployment, now_ms)
        }
        (Some(auth_ms), None) => start(principal, auth_ms, Assurance::IdpAuthTime, policy, now_ms),
        (Some(auth_ms), Some(record)) => with_auth_time(record, auth_ms, policy, now_ms),
    }
}

#[cfg(test)]
#[path = "record_tests.rs"]
mod tests;
