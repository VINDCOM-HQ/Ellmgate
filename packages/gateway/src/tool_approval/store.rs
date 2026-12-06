use std::time::Duration;

use async_trait::async_trait;
use ellmgate_gateway_api::approvals::ToolApprovalDecisionKind;
use redis::aio::ConnectionManager;
use uuid::Uuid;

use super::PendingApproval;

const PENDING_PREFIX: &str = "ibgw:apr:p:";
const DECISION_PREFIX: &str = "ibgw:apr:d:";
const SESSION_PREFIX: &str = "ibgw:apr:s:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recorded {
    Fresh,
    AlreadyAnswered,
    NotPending,
    Unavailable,
}

const RECORD_SCRIPT: &str = "if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'EX', ARGV[2]) then return 1 end return 0";

const FINISH_SCRIPT: &str = "redis.call('DEL', KEYS[1]) local decided = redis.call('GET', KEYS[2]) redis.call('DEL', KEYS[2]) return decided";

#[async_trait]
pub trait ApprovalStore: Send + Sync {
    async fn open(&self, id: Uuid, pending: &PendingApproval, lifetime: Duration) -> bool;
    async fn pending(&self, id: Uuid) -> Option<PendingApproval>;
    async fn record_decision(
        &self,
        id: Uuid,
        decision: ToolApprovalDecisionKind,
        lifetime: Duration,
    ) -> Recorded;
    async fn decision(&self, id: Uuid) -> Option<ToolApprovalDecisionKind>;
    async fn finish(&self, id: Uuid) -> Option<ToolApprovalDecisionKind>;
    async fn session_approved(&self, key: &str) -> bool;
    async fn remember_session(&self, key: &str, lifetime: Duration);
}

pub struct RedisApprovalStore {
    redis: ConnectionManager,
}

impl RedisApprovalStore {
    #[must_use]
    pub fn new(redis: ConnectionManager) -> Self {
        Self { redis }
    }
}

fn pending_key(id: Uuid) -> String {
    format!("{PENDING_PREFIX}{id}")
}

fn decision_key(id: Uuid) -> String {
    format!("{DECISION_PREFIX}{id}")
}

fn session_key(key: &str) -> String {
    format!("{SESSION_PREFIX}{key}")
}

fn seconds(lifetime: Duration) -> u64 {
    lifetime.as_secs().max(1)
}

fn decision_from(raw: &str) -> Option<ToolApprovalDecisionKind> {
    serde_json::from_value(serde_json::Value::String(raw.to_string())).ok()
}

fn log_failure(operation: &'static str, error: &redis::RedisError) {
    tracing::warn!(
        event = "tool_approval_store",
        operation,
        timed_out = error.is_timeout(),
        "the tool approval store could not be reached"
    );
}

#[async_trait]
impl ApprovalStore for RedisApprovalStore {
    async fn open(&self, id: Uuid, pending: &PendingApproval, lifetime: Duration) -> bool {
        let Ok(payload) = serde_json::to_string(pending) else {
            return false;
        };
        let mut connection = self.redis.clone();
        let stored: Result<Option<()>, redis::RedisError> = redis::cmd("SET")
            .arg(pending_key(id))
            .arg(payload)
            .arg("NX")
            .arg("EX")
            .arg(seconds(lifetime))
            .query_async(&mut connection)
            .await;
        match stored {
            Ok(Some(())) => true,
            Ok(None) => false,
            Err(error) => {
                log_failure("open", &error);
                false
            }
        }
    }

    async fn pending(&self, id: Uuid) -> Option<PendingApproval> {
        let mut connection = self.redis.clone();
        let read: Result<Option<String>, redis::RedisError> = redis::cmd("GET")
            .arg(pending_key(id))
            .query_async(&mut connection)
            .await;
        match read {
            Ok(Some(raw)) => serde_json::from_str(&raw).ok(),
            Ok(None) => None,
            Err(error) => {
                log_failure("pending", &error);
                None
            }
        }
    }

    async fn record_decision(
        &self,
        id: Uuid,
        decision: ToolApprovalDecisionKind,
        lifetime: Duration,
    ) -> Recorded {
        let mut connection = self.redis.clone();
        let stored: Result<i64, redis::RedisError> = redis::cmd("EVAL")
            .arg(RECORD_SCRIPT)
            .arg(2)
            .arg(pending_key(id))
            .arg(decision_key(id))
            .arg(decision.as_str())
            .arg(seconds(lifetime))
            .query_async(&mut connection)
            .await;
        match stored {
            Ok(1) => Recorded::Fresh,
            Ok(0) => Recorded::AlreadyAnswered,
            Ok(_) => Recorded::NotPending,
            Err(error) => {
                log_failure("record_decision", &error);
                Recorded::Unavailable
            }
        }
    }

    async fn decision(&self, id: Uuid) -> Option<ToolApprovalDecisionKind> {
        let mut connection = self.redis.clone();
        let read: Result<Option<String>, redis::RedisError> = redis::cmd("GET")
            .arg(decision_key(id))
            .query_async(&mut connection)
            .await;
        match read {
            Ok(Some(raw)) => decision_from(&raw),
            Ok(None) => None,
            Err(error) => {
                log_failure("decision", &error);
                None
            }
        }
    }

    async fn finish(&self, id: Uuid) -> Option<ToolApprovalDecisionKind> {
        let mut connection = self.redis.clone();
        let read: Result<Option<String>, redis::RedisError> = redis::cmd("EVAL")
            .arg(FINISH_SCRIPT)
            .arg(2)
            .arg(pending_key(id))
            .arg(decision_key(id))
            .query_async(&mut connection)
            .await;
        match read {
            Ok(Some(raw)) => decision_from(&raw),
            Ok(None) => None,
            Err(error) => {
                log_failure("finish", &error);
                None
            }
        }
    }

    async fn session_approved(&self, key: &str) -> bool {
        let mut connection = self.redis.clone();
        let read: Result<bool, redis::RedisError> = redis::cmd("EXISTS")
            .arg(session_key(key))
            .query_async(&mut connection)
            .await;
        match read {
            Ok(found) => found,
            Err(error) => {
                log_failure("session_approved", &error);
                false
            }
        }
    }

    async fn remember_session(&self, key: &str, lifetime: Duration) {
        let mut connection = self.redis.clone();
        let stored: Result<(), redis::RedisError> = redis::cmd("SET")
            .arg(session_key(key))
            .arg("1")
            .arg("EX")
            .arg(seconds(lifetime))
            .query_async(&mut connection)
            .await;
        if let Err(error) = stored {
            log_failure("remember_session", &error);
        }
    }
}

#[cfg(test)]
pub(crate) mod memory {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Duration;

    use async_trait::async_trait;
    use ellmgate_gateway_api::approvals::ToolApprovalDecisionKind;
    use uuid::Uuid;

    use super::{ApprovalStore, Recorded};
    use crate::tool_approval::PendingApproval;

    #[derive(Default)]
    pub(crate) struct MemoryApprovalStore {
        pending: Mutex<HashMap<Uuid, PendingApproval>>,
        decisions: Mutex<HashMap<Uuid, ToolApprovalDecisionKind>>,
        sessions: Mutex<Vec<String>>,
        pub(crate) unavailable: bool,
    }

    impl MemoryApprovalStore {
        pub(crate) fn unavailable() -> Self {
            Self {
                unavailable: true,
                ..Self::default()
            }
        }

        pub(crate) fn pending_ids(&self) -> Vec<Uuid> {
            self.pending
                .lock()
                .map(|guard| guard.keys().copied().collect())
                .unwrap_or_default()
        }

        pub(crate) fn remembered(&self) -> Vec<String> {
            self.sessions
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default()
        }
    }

    #[async_trait]
    impl ApprovalStore for MemoryApprovalStore {
        async fn open(&self, id: Uuid, pending: &PendingApproval, _lifetime: Duration) -> bool {
            if self.unavailable {
                return false;
            }
            self.pending
                .lock()
                .map(|mut guard| guard.insert(id, pending.clone()).is_none())
                .unwrap_or(false)
        }

        async fn pending(&self, id: Uuid) -> Option<PendingApproval> {
            self.pending
                .lock()
                .ok()
                .and_then(|guard| guard.get(&id).cloned())
        }

        async fn record_decision(
            &self,
            id: Uuid,
            decision: ToolApprovalDecisionKind,
            _lifetime: Duration,
        ) -> Recorded {
            if self.unavailable {
                return Recorded::Unavailable;
            }
            let pending = self
                .pending
                .lock()
                .map(|guard| guard.contains_key(&id))
                .unwrap_or(false);
            if !pending {
                return Recorded::NotPending;
            }
            let Ok(mut guard) = self.decisions.lock() else {
                return Recorded::Unavailable;
            };
            if guard.contains_key(&id) {
                return Recorded::AlreadyAnswered;
            }
            guard.insert(id, decision);
            Recorded::Fresh
        }

        async fn decision(&self, id: Uuid) -> Option<ToolApprovalDecisionKind> {
            self.decisions
                .lock()
                .ok()
                .and_then(|guard| guard.get(&id).copied())
        }

        async fn finish(&self, id: Uuid) -> Option<ToolApprovalDecisionKind> {
            if let Ok(mut guard) = self.pending.lock() {
                guard.remove(&id);
            }
            self.decisions
                .lock()
                .ok()
                .and_then(|mut guard| guard.remove(&id))
        }

        async fn session_approved(&self, key: &str) -> bool {
            self.sessions
                .lock()
                .map(|guard| guard.iter().any(|stored| stored == key))
                .unwrap_or(false)
        }

        async fn remember_session(&self, key: &str, _lifetime: Duration) {
            if let Ok(mut guard) = self.sessions.lock() {
                guard.push(key.to_string());
            }
        }
    }
}
