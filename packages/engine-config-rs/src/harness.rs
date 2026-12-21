use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const HARNESS_VERSION_MAX: u64 = 9_007_199_254_740_991;
pub const WORKING_RULES_MAX_LEN: usize = 4000;
pub const TOOL_NAME_MAX_LEN: usize = 128;
pub const TOOL_SET_MAX: usize = 128;
pub const TOOL_GUIDANCE_MAX: usize = 64;
pub const TOOL_GUIDANCE_MAX_LEN: usize = 1000;
pub const DELEGATION_TARGETS_MAX: usize = 32;
pub const NAME_MAX_LEN: usize = 128;
pub const DELEGATION_DEPTH_MAX: u32 = 2;
pub const DELEGATION_PARALLEL_MAX: u32 = 16;
pub const SKILLS_MAX: usize = 32;
pub const CHECK_SCRIPTS_MAX: usize = 16;
pub const CHECK_SCRIPT_NAME_MAX_LEN: usize = 64;
pub const CHECK_SCRIPT_CONTENT_MAX_LEN: usize = 65_536;
pub const DIGEST_LEN: usize = 64;
pub const TRIGGERS_MAX: usize = 16;
pub const DELEGATE_PROMPT_MAX_LEN: usize = 2000;
pub const REMINDER_MAX_LEN: usize = 500;
pub const MAX_STEPS_MAX: u32 = 200;
pub const WALL_TIME_MINUTES_MAX: u32 = 1440;
pub const MAX_RETRIES_MAX: u32 = 10;
pub const CANDIDATES_MAX: u32 = 4;
pub const SPEND_CEILING_USD_MAX: f64 = 1000.0;
pub const LESSONS_KEPT_MAX: u32 = 50;

pub const TOOL_NAME_PATTERN: &str = "^[A-Za-z0-9_.:-]{1,128}$";
pub const TOOL_SET_ENTRY_PATTERN: &str = "^(?:[A-Za-z0-9_.:-]{1,128}|[A-Za-z0-9_.:-]{1,126}:\\*)$";
pub const TOOL_PATTERN_SUFFIX: &str = ":*";
pub const CHECK_SCRIPT_NAME_PATTERN: &str = "^[a-z0-9-]{1,64}$";
pub const DIGEST_PATTERN: &str = "^[a-f0-9]{64}$";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessDefinition {
    pub version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_rules: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_set: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_guidance: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation: Option<HarnessDelegation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_scripts: Option<Vec<CheckScript>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub triggers: Option<Vec<Trigger>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<HarnessLimits>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub improvement: Option<HarnessImprovement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lessons: Option<HarnessLessons>,
}

pub const CUSTOM_PERSONAS_TARGET: &str = "@custom-personas";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DelegationMode {
    ReadOnly,
    #[default]
    Write,
}

impl DelegationMode {
    pub const ALL: [&'static str; 2] = ["read_only", "write"];
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessDelegation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub targets: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_parallel: Option<u32>,
    #[serde(default)]
    pub mode: DelegationMode,
    #[serde(default)]
    pub require_scope: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckInterpreter {
    Sh,
    Bash,
    Pwsh,
    Python,
    Node,
}

impl CheckInterpreter {
    pub const ALL: [&'static str; 5] = ["sh", "bash", "pwsh", "python", "node"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckScript {
    pub name: String,
    pub interpreter: CheckInterpreter,
    pub digest: String,
    pub content: String,
}

pub fn content_digest(content: &str) -> String {
    Sha256::digest(content.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl CheckScript {
    pub fn digest_matches(&self) -> bool {
        content_digest(&self.content) == self.digest
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TriggerEvent {
    FileChanged,
    SubagentFinished,
    CheckFailed,
    BeforeFinish,
}

impl TriggerEvent {
    pub const ALL: [&'static str; 4] = [
        "file_changed",
        "subagent_finished",
        "check_failed",
        "before_finish",
    ];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TriggerAction {
    RunScript { script: String },
    DelegateCheck { persona: String, prompt: String },
    Remind { text: String },
}

impl TriggerAction {
    pub const KINDS: [&'static str; 3] = ["run_script", "delegate_check", "remind"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trigger {
    pub event: TriggerEvent,
    pub action: TriggerAction,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessLimits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_steps: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wall_time_minutes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImprovementMode {
    #[default]
    Off,
    Offer,
    Automatic,
}

impl ImprovementMode {
    pub const ALL: [&'static str; 3] = ["off", "offer", "automatic"];
}

const fn default_candidates() -> u32 {
    2
}

const fn default_lessons_kept() -> u32 {
    20
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessImprovement {
    #[serde(default)]
    pub mode: ImprovementMode,
    #[serde(default = "default_candidates")]
    pub candidates: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_ceiling_usd: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessLessons {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_lessons_kept")]
    pub max_kept: u32,
}

pub const SUBAGENT_DEPTH_MAX: u32 = 2;
pub const SUBAGENT_RUNNING_MAX: u32 = 16;
pub const SUBAGENT_QUEUED_MAX: u32 = 16;
pub const HEAVY_SHELL_MAX: u32 = 16;
pub const RESOURCE_BUFFER_PERCENT_MAX: u32 = 90;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SubagentPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_running: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_queued: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_heavy_shell: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_buffer_percent: Option<u32>,
}

pub const IMPROVEMENT_AGENTS_MAX: usize = 64;
pub const AGENT_NAME_PATTERN: &str = "^[a-z0-9][a-z0-9-]{0,127}$";

pub fn is_agent_name(name: &str) -> bool {
    let mut characters = name.chars();
    let leads = characters
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit());
    leads
        && name.len() <= NAME_MAX_LEN
        && characters.all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EveryAgent {
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ImprovementAgents {
    Every(EveryAgent),
    Named(Vec<String>),
}

impl ImprovementAgents {
    pub fn includes(&self, agent: &str) -> bool {
        match self {
            ImprovementAgents::Every(EveryAgent::All) => true,
            ImprovementAgents::Named(names) => names.iter().any(|name| name == agent),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImprovementPolicy {
    pub agents: ImprovementAgents,
    pub lessons: bool,
}

#[cfg(test)]
#[path = "harness_tests.rs"]
mod tests;
