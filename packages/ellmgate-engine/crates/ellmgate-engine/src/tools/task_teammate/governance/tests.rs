use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::delegation::{self, SessionRules};
use crate::permission::{Decision, Reply};

#[path = "calls_tests.rs"]
mod calls;
#[path = "links_tests.rs"]
mod links;
#[path = "live_tests.rs"]
mod live;
#[path = "runs_tests.rs"]
mod runs;
#[path = "world_tests.rs"]
mod world;

use calls::{
    CONVERSATIONAL, INERT, READ_ONLY_EDIT_REFUSAL, allow_everything, allow_updates, ask_everything,
    bash, block_updates, general_restrictions, hostile, hostile_alias, offered_tools,
    only_bash_allowed, outcome, persistence_calls, prompts, protected_cases, refused_as_protected,
    refused_under, root_calls, shell_decided, shell_refused_as_protected, slashed, stored,
    with_admin_deny, write_refusal,
};
use links::{LinkGuard, link_to, system_folder};
use live::{
    Model, QUEUE_CAP, Script, Step, background, call, child_of_build, fails_closed, live,
    move_on_disk, resume, task_id_of,
};
use world::{
    Caller, Seen, WAIT, World, approve_everything, cast, decided, denial_published,
    denial_published_any, elevated, fetch, finished, govern_all, refusal_audited, settle, spin,
    sql, under_policy, wait_until, with_test_key, world,
};

#[path = "ceilings_tests.rs"]
mod ceilings;
#[path = "claims_tests.rs"]
mod claims;
#[path = "credential_clis_tests.rs"]
mod credential_clis;
#[path = "git_config_tests.rs"]
mod git_config;
#[path = "harness_delegation_tests.rs"]
mod harness_delegation;
#[path = "improvement_tests.rs"]
mod improvement;
#[path = "lessons_turn_tests.rs"]
mod lessons_turn;
#[path = "lifecycle_tests.rs"]
mod lifecycle;
#[path = "matrix_tests.rs"]
mod matrix;
#[path = "mode_switch_tests.rs"]
mod mode_switch;
#[path = "persistence_tests.rs"]
mod persistence;
#[path = "plan_mode_tests.rs"]
mod plan_mode;
#[path = "protected_writes_tests.rs"]
mod protected_writes;
#[path = "robustness_tests.rs"]
mod robustness;
#[path = "scheduling_tests.rs"]
mod scheduling;
#[path = "scope_paths_tests.rs"]
mod scope_paths;
#[path = "scopes_tests.rs"]
mod scopes;
#[path = "seals_tests.rs"]
mod seals;
#[path = "sub_agents_tests.rs"]
mod sub_agents;
#[path = "triggers_tests.rs"]
mod triggers;
#[path = "unoffered_tools_tests.rs"]
mod unoffered_tools;
#[path = "usability_tests.rs"]
mod usability;
#[path = "usability_corpus_tests.rs"]
mod usability_corpus;
#[path = "usage_tests.rs"]
mod usage;
