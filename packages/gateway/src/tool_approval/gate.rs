use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use ellmgate_gateway_api::approvals::{
    ARGUMENTS_SUMMARY_MAX_CHARS, ToolApprovalDecisionKind, ToolApprovalOutcome,
    ToolApprovalRequested, ToolApprovalResolved,
};
use ellmgate_gateway_api::turn_events::TurnEvent;
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::audit::{ApprovalAuditSink, AuditEntry, AuditedOutcome};
use super::store::ApprovalStore;
use super::{DECISION_GRACE_SECONDS, POLL_INTERVAL, PendingApproval, SESSION_APPROVAL_TTL_SECONDS};
use crate::ids::{TenantId, UserId};

const RESOLVED_SEND_LIMIT: Duration = Duration::from_secs(5);
const ELLIPSIS: char = '\u{2026}';

#[async_trait]
pub trait ApprovalChannel: Send + Sync {
    async fn emit(&self, event: TurnEvent);
    fn closed(&self) -> bool;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalScope {
    pub tenant: TenantId,
    pub user: UserId,
    pub session_id: Uuid,
    pub policy_fingerprint: String,
}

#[derive(Debug, Clone, Copy)]
pub struct ApprovalAsk<'a> {
    pub wire_name: &'a str,
    pub server_name: &'a str,
    pub arguments: &'a str,
    pub session_approval: bool,
    pub decided_by: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    CoveredBySession,
    AllowedOnce,
    AllowedForSession,
    Denied,
    TimedOut,
    Abandoned,
    Unavailable,
    Unaudited,
}

impl Answer {
    #[must_use]
    pub const fn allows(self) -> bool {
        matches!(
            self,
            Self::CoveredBySession | Self::AllowedOnce | Self::AllowedForSession
        )
    }

    const fn resolved(self) -> Option<ToolApprovalOutcome> {
        match self {
            Self::AllowedOnce => Some(ToolApprovalOutcome::AllowedOnce),
            Self::AllowedForSession => Some(ToolApprovalOutcome::AllowedForSession),
            Self::Denied => Some(ToolApprovalOutcome::Denied),
            Self::TimedOut => Some(ToolApprovalOutcome::TimedOut),
            Self::Unaudited => Some(ToolApprovalOutcome::Denied),
            Self::CoveredBySession | Self::Abandoned | Self::Unavailable => None,
        }
    }

    const fn audited(self) -> Option<AuditedOutcome> {
        match self {
            Self::AllowedOnce => Some(AuditedOutcome::AllowedOnce),
            Self::AllowedForSession => Some(AuditedOutcome::AllowedForSession),
            Self::Denied => Some(AuditedOutcome::Denied),
            Self::TimedOut => Some(AuditedOutcome::TimedOut),
            Self::Abandoned => Some(AuditedOutcome::Abandoned),
            Self::Unavailable => Some(AuditedOutcome::Unavailable),
            Self::CoveredBySession => Some(AuditedOutcome::CoveredBySession),
            Self::Unaudited => None,
        }
    }

    const fn of(decision: ToolApprovalDecisionKind, session_offered: bool) -> Self {
        match decision {
            ToolApprovalDecisionKind::AllowOnce => Self::AllowedOnce,
            ToolApprovalDecisionKind::AllowAlways if session_offered => Self::AllowedForSession,
            ToolApprovalDecisionKind::AllowAlways => Self::AllowedOnce,
            ToolApprovalDecisionKind::Deny => Self::Denied,
        }
    }
}

enum Stopped {
    Decided,
    Closed,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArgumentsSummary {
    pub text: String,
    pub truncated: bool,
}

#[must_use]
pub fn arguments_summary(arguments: &str) -> ArgumentsSummary {
    let compact = serde_json::from_str::<Value>(arguments)
        .ok()
        .and_then(|value| serde_json::to_string(&value).ok())
        .unwrap_or_else(|| arguments.trim().to_string());
    let truncated = compact.chars().count() > ARGUMENTS_SUMMARY_MAX_CHARS;
    if !truncated {
        return ArgumentsSummary {
            text: compact,
            truncated,
        };
    }
    let kept: String = compact
        .chars()
        .take(ARGUMENTS_SUMMARY_MAX_CHARS - 1)
        .chain(std::iter::once(ELLIPSIS))
        .collect();
    ArgumentsSummary {
        text: kept,
        truncated,
    }
}

fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(key, _)| *key);
            Value::Object(
                entries
                    .into_iter()
                    .map(|(key, value)| (key.clone(), canonical(value)))
                    .collect(),
            )
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

#[must_use]
pub fn canonical_arguments(arguments: &str) -> String {
    serde_json::from_str::<Value>(arguments)
        .map(|value| canonical(&value).to_string())
        .unwrap_or_else(|_| arguments.trim().to_string())
}

pub struct TurnApprovals {
    store: Arc<dyn ApprovalStore>,
    audit: Arc<dyn ApprovalAuditSink>,
    scope: ApprovalScope,
    timeout: Duration,
    poll: Duration,
    asking: tokio::sync::Mutex<()>,
}

impl TurnApprovals {
    #[must_use]
    pub fn new(
        store: Arc<dyn ApprovalStore>,
        audit: Arc<dyn ApprovalAuditSink>,
        scope: ApprovalScope,
        timeout: Duration,
    ) -> Self {
        Self {
            store,
            audit,
            scope,
            timeout,
            poll: POLL_INTERVAL,
            asking: tokio::sync::Mutex::new(()),
        }
    }

    #[must_use]
    pub fn polling_every(self, poll: Duration) -> Self {
        Self { poll, ..self }
    }

    #[must_use]
    pub fn session_key(
        &self,
        server_name: &str,
        wire_name: &str,
        arguments: &str,
        decided_by: &str,
    ) -> String {
        let mut hasher = Sha256::new();
        for part in [
            self.scope.tenant.to_string(),
            self.scope.user.to_string(),
            self.scope.session_id.to_string(),
            self.scope.policy_fingerprint.clone(),
            server_name.to_string(),
            wire_name.to_string(),
            canonical_arguments(arguments),
            decided_by.to_string(),
        ] {
            hasher.update(part.as_bytes());
            hasher.update([0x1f]);
        }
        hex::encode(hasher.finalize())
    }

    pub async fn ask(&self, ask: ApprovalAsk<'_>, channel: &dyn ApprovalChannel) -> Answer {
        let _one_at_a_time = self.asking.lock().await;
        let summary = arguments_summary(ask.arguments);
        let ask = ApprovalAsk {
            session_approval: ask.session_approval && !summary.truncated,
            ..ask
        };
        let key = self.session_key(
            ask.server_name,
            ask.wire_name,
            ask.arguments,
            ask.decided_by,
        );
        if ask.session_approval && self.store.session_approved(&key).await {
            return self
                .recorded(Uuid::new_v4(), ask, Answer::CoveredBySession)
                .await;
        }
        let id = Uuid::new_v4();
        let decided = self.ask_person(id, ask, summary.text, channel).await;
        let answer = self.recorded(id, ask, decided).await;
        if answer == Answer::AllowedForSession {
            self.store
                .remember_session(&key, Duration::from_secs(SESSION_APPROVAL_TTL_SECONDS))
                .await;
        }
        if let Some(outcome) = answer.resolved() {
            let resolved = channel.emit(TurnEvent::ApprovalResolved(ToolApprovalResolved {
                id: id.to_string(),
                outcome,
            }));
            let _ = tokio::time::timeout(RESOLVED_SEND_LIMIT, resolved).await;
        }
        answer
    }

    async fn recorded(&self, approval_id: Uuid, ask: ApprovalAsk<'_>, answer: Answer) -> Answer {
        let Some(outcome) = answer.audited() else {
            return answer;
        };
        let audited = self
            .audit
            .record(AuditEntry {
                approval_id,
                outcome,
                tool_name: ask.wire_name.to_string(),
                server_name: ask.server_name.to_string(),
                policy: None,
            })
            .await;
        if audited || !answer.allows() {
            return answer;
        }
        tracing::warn!(
            tool = %ask.wire_name,
            "tool call refused: its approval could not be recorded in the audit trail"
        );
        Answer::Unaudited
    }

    async fn ask_person(
        &self,
        id: Uuid,
        ask: ApprovalAsk<'_>,
        arguments_summary: String,
        channel: &dyn ApprovalChannel,
    ) -> Answer {
        let pending = PendingApproval {
            tenant_id: self.scope.tenant.as_uuid(),
            user_id: self.scope.user.as_uuid(),
            session_id: self.scope.session_id,
            session_approval: ask.session_approval,
        };
        let lifetime = self.timeout + Duration::from_secs(DECISION_GRACE_SECONDS);
        if !self.store.open(id, &pending, lifetime).await {
            return Answer::Unavailable;
        }
        let deadline = tokio::time::Instant::now() + self.timeout;
        let expires_at = crate::clock::now()
            + chrono::Duration::from_std(self.timeout).unwrap_or_else(|_| chrono::Duration::zero());
        let requested = channel.emit(TurnEvent::ApprovalRequested(ToolApprovalRequested {
            id: id.to_string(),
            tool_name: ask.wire_name.to_string(),
            server_name: ask.server_name.to_string(),
            arguments_summary,
            session_approval: ask.session_approval,
            expires_at,
        }));
        let stopped = match tokio::time::timeout_at(deadline, requested).await {
            Ok(()) => self.wait(id, deadline, channel).await,
            Err(_) => Stopped::Closed,
        };
        match (self.store.finish(id).await, stopped) {
            (Some(decision), _) => Answer::of(decision, ask.session_approval),
            (None, Stopped::Closed) => Answer::Abandoned,
            (None, Stopped::Expired) => Answer::TimedOut,
            (None, Stopped::Decided) => Answer::Denied,
        }
    }

    async fn wait(
        &self,
        id: Uuid,
        deadline: tokio::time::Instant,
        channel: &dyn ApprovalChannel,
    ) -> Stopped {
        loop {
            if self.store.decision(id).await.is_some() {
                return Stopped::Decided;
            }
            if channel.closed() {
                return Stopped::Closed;
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return Stopped::Expired;
            }
            tokio::time::sleep(self.poll.min(deadline - now)).await;
        }
    }
}

#[cfg(test)]
#[path = "gate_tests.rs"]
mod tests;
