use std::sync::atomic::{AtomicU64, Ordering};

use chrono::SubsecRound;
use ellmgate_gateway_api::sessions::{PolicyHold, PolicyHoldReason};
use redis::aio::ConnectionManager;
use tracing::{error, warn};
use uuid::Uuid;

use crate::admin::{PolicyBlockSettings, PolicyOnBlock};
use crate::ids::TenantId;
use crate::tool_approval::audit::RepeatedBlocks;
use crate::tool_policy::ToolPolicyRefusal;

const LIMIT_MIN: u32 = 1;
const LIMIT_MAX: u32 = 10;
const SESSION_COUNT_TTL_SECS: u64 = 30 * 24 * 60 * 60;
pub(crate) const COUNT_UNAVAILABLE_REPORT_SECS: u64 = 300;
const NEVER_REPORTED: u64 = u64::MAX;

#[derive(Debug)]
pub(crate) struct CountUnavailable {
    last_reported: AtomicU64,
}

impl CountUnavailable {
    #[must_use]
    pub(crate) const fn new() -> Self {
        Self {
            last_reported: AtomicU64::new(NEVER_REPORTED),
        }
    }

    pub(crate) fn observe(&self, now_secs: u64) -> bool {
        crate::operational_metrics::POLICY_BLOCK_COUNT_UNAVAILABLE.fetch_add(1, Ordering::Relaxed);
        let last = self.last_reported.load(Ordering::Relaxed);
        let due = last == NEVER_REPORTED
            || now_secs.saturating_sub(last) >= COUNT_UNAVAILABLE_REPORT_SECS;
        due && self
            .last_reported
            .compare_exchange(last, now_secs, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
    }
}

static COUNT_UNAVAILABLE: CountUnavailable = CountUnavailable::new();

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CountFailure {
    pub report: bool,
}

fn report_count_unavailable(
    signal: &CountUnavailable,
    tenant: TenantId,
    failure: &redis::RedisError,
) -> CountFailure {
    let report = signal.observe(now_secs());
    if report {
        error!(
            event = "security.policy_block_count_unavailable",
            tenant = %tenant,
            error = %failure,
            "the organisation's per-session block limit is not applying: the session block count cannot be kept; the per-turn limit still applies"
        );
    } else {
        warn!(
            error = %failure,
            "the session's organisation block count could not be recorded; the per-turn limit still applies"
        );
    }
    CountFailure { report }
}

pub(crate) const POLICY_BLOCKED_FINISH: &str = "policy_blocked";
pub(crate) const POLICY_BLOCK_LIMIT_FINISH: &str = "policy_block_limit";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TurnPolicyEnd {
    pub reason: PolicyHoldReason,
    pub refusal_class: String,
    pub tool_name: String,
    pub server_name: String,
    pub repeated: Option<RepeatedBlocks>,
}

impl TurnPolicyEnd {
    #[must_use]
    pub(crate) const fn finish_reason(&self) -> &'static str {
        match self.reason {
            PolicyHoldReason::PolicyBlocked => POLICY_BLOCKED_FINISH,
            PolicyHoldReason::PolicyBlockLimit | PolicyHoldReason::SessionLimit => {
                POLICY_BLOCK_LIMIT_FINISH
            }
        }
    }

    #[must_use]
    pub(crate) fn refusal_class(&self) -> &str {
        &self.refusal_class
    }

    #[must_use]
    pub(crate) fn hold(&self, held_at: chrono::DateTime<chrono::Utc>) -> PolicyHold {
        PolicyHold::new(
            crate::tool_policy::contract_refusal_class(&self.refusal_class).to_string(),
            held_at.trunc_subsecs(3),
            self.reason,
        )
    }
}

fn clamped(limit: u32) -> u32 {
    limit.clamp(LIMIT_MIN, LIMIT_MAX)
}

#[derive(Debug, Clone)]
pub(crate) struct PolicyBlockTurn {
    settings: PolicyBlockSettings,
    blocks: u32,
}

impl PolicyBlockTurn {
    #[must_use]
    pub(crate) const fn new(settings: PolicyBlockSettings) -> Self {
        Self {
            settings,
            blocks: 0,
        }
    }

    fn mode(&self, refusal: &ToolPolicyRefusal) -> PolicyOnBlock {
        match refusal.on_block {
            Some(chosen) if self.settings.allow_policy_override => chosen,
            _ => self.settings.default,
        }
    }

    fn reason(
        &self,
        refusals: &[&ToolPolicyRefusal],
        repeated: Option<RepeatedBlocks>,
    ) -> Option<PolicyHoldReason> {
        if repeated.is_some() {
            return Some(PolicyHoldReason::SessionLimit);
        }
        if refusals
            .iter()
            .any(|refusal| self.mode(refusal) == PolicyOnBlock::EndTurn)
        {
            return Some(PolicyHoldReason::PolicyBlocked);
        }
        (self.blocks >= clamped(self.settings.per_turn_limit))
            .then_some(PolicyHoldReason::PolicyBlockLimit)
    }

    #[must_use]
    pub(crate) fn observe(
        &mut self,
        refusals: &[&ToolPolicyRefusal],
        session_blocks: Option<u32>,
    ) -> Option<TurnPolicyEnd> {
        let first = refusals.first()?;
        let count = u32::try_from(refusals.len()).unwrap_or(u32::MAX);
        self.blocks = self.blocks.saturating_add(count);
        let limit = clamped(self.settings.per_session_limit);
        let repeated = session_blocks
            .filter(|blocks| *blocks >= limit)
            .map(|blocks| RepeatedBlocks { blocks, limit });
        let reason = self.reason(refusals, repeated)?;
        Some(TurnPolicyEnd {
            reason,
            refusal_class: first.refusal_class.clone(),
            tool_name: first.tool_name.clone(),
            server_name: first.server_name.clone(),
            repeated,
        })
    }
}

fn session_key(tenant: TenantId, session_id: Uuid) -> String {
    format!("ibgw:policy_blocks:t:{tenant}:s:{session_id}")
}

#[cfg(test)]
pub(crate) async fn count_session_blocks(
    redis: &ConnectionManager,
    tenant: TenantId,
    session_id: Uuid,
    added: u32,
) -> Option<u32> {
    count_session_blocks_outcome(redis, tenant, session_id, added)
        .await
        .ok()
}

pub(crate) async fn count_session_blocks_outcome(
    redis: &ConnectionManager,
    tenant: TenantId,
    session_id: Uuid,
    added: u32,
) -> Result<u32, CountFailure> {
    count_session_blocks_with(redis, tenant, session_id, added, &COUNT_UNAVAILABLE).await
}

pub(crate) async fn count_session_blocks_with(
    redis: &ConnectionManager,
    tenant: TenantId,
    session_id: Uuid,
    added: u32,
    signal: &CountUnavailable,
) -> Result<u32, CountFailure> {
    let key = session_key(tenant, session_id);
    let mut conn = redis.clone();
    match redis::pipe()
        .atomic()
        .cmd("INCRBY")
        .arg(&key)
        .arg(added)
        .cmd("EXPIRE")
        .arg(&key)
        .arg(SESSION_COUNT_TTL_SECS)
        .query_async::<(i64, i64)>(&mut conn)
        .await
    {
        Ok((total, _)) => Ok(u32::try_from(total).unwrap_or(u32::MAX)),
        Err(failure) => Err(report_count_unavailable(signal, tenant, &failure)),
    }
}

pub(crate) async fn reset_session_blocks(
    redis: &ConnectionManager,
    tenant: TenantId,
    session_id: Uuid,
) -> bool {
    let mut conn = redis.clone();
    match redis::cmd("DEL")
        .arg(session_key(tenant, session_id))
        .query_async::<i64>(&mut conn)
        .await
    {
        Ok(_) => true,
        Err(error) => {
            warn!(
                error = %error,
                "the session's organisation block count could not be reset; the next block may pause the session again"
            );
            false
        }
    }
}

#[cfg(test)]
#[path = "policy_block_tests.rs"]
mod tests;
