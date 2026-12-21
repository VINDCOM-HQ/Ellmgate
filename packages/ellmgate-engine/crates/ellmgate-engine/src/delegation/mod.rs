use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{Value, json};

use crate::AppState;

pub(crate) const MAX_SUBAGENT_DEPTH: usize = 2;
pub(crate) const MAX_RUNNING_SUBAGENTS: usize = 8;
pub(crate) const MAX_QUEUED_SUBAGENTS: usize = 16;
pub(crate) const MAX_AGENT_STEPS: i64 = 200;

pub(crate) const DEPTH_PERMISSION: &str = "subagent_depth";
pub(crate) const QUEUE_PERMISSION: &str = "subagent_queue";
pub(crate) const STEPS_PERMISSION: &str = "agent_steps";
pub(crate) const TASK_PERMISSION: &str = "task";
pub(crate) const INTEGRITY_PERMISSION: &str = "session_integrity_failed";
pub(crate) const READ_ONLY_SHELL_PERMISSION: &str = "read_only_shell";
pub(crate) const REFRESH_PERMISSION: &str = "delegation_refresh";
const GENERATION_FIELD: &str = "generation";

const DELEGATED_FIELD: &str = "delegated";
const RECORD_FIELD: &str = "delegation";
const PARENT_AGENT_FIELD: &str = "parentAgent";
const PARENT_AGENTS_FIELD: &str = "parentAgents";
const POLICY_TAGS: [&str; 3] = ["managed", "managedLayer", crate::permission::AUTHORITY_ONLY];
const MAX_ANCESTORS: usize = 32;

pub(crate) mod claims;
pub(crate) mod limits;
pub(crate) mod seal;
pub(crate) mod slots;

mod inherited_tools;
mod lineage;
mod messages;
mod rules;
mod scope;
mod scope_check;
mod scope_rules;
mod tree;

pub(crate) use inherited_tools::*;
pub(crate) use lineage::*;
pub(crate) use messages::*;
pub(crate) use rules::*;
pub(crate) use scope::*;
pub(crate) use scope_check::*;
pub(crate) use scope_rules::*;
pub(crate) use tree::*;

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Scope {
    pub root: Option<String>,
    pub agent: String,
    pub ceilings: Arc<[Vec<Value>]>,
    pub delegators: Arc<[String]>,
}

static SCOPES: OnceLock<Mutex<HashMap<String, Scope>>> = OnceLock::new();
static LEASES: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
static TREES: OnceLock<Mutex<HashMap<String, (u64, String)>>> = OnceLock::new();
static TREE_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static FRESHEST: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static READ_ONLY_CEILING: OnceLock<Vec<Vec<Value>>> = OnceLock::new();

fn locked<T: Default>(cell: &'static OnceLock<Mutex<T>>) -> std::sync::MutexGuard<'static, T> {
    cell.get_or_init(|| Mutex::new(T::default()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "turn_limits_tests.rs"]
mod turn_limits_tests;

#[cfg(test)]
#[path = "may_delegate_tests.rs"]
mod may_delegate_tests;
