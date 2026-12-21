use std::sync::OnceLock;

use serde::Deserialize;

pub(super) const CONTRACT_TEXT: &str =
    include_str!("../../../../../platform-core/src/schemas/policy-capabilities.json");
pub(super) const ALLOW_LIST_TEXT: &str =
    include_str!("../../../../../platform-core/src/schemas/policy-readonly-allowlist.json");

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ControlDefinition {
    pub id: String,
    pub version: u32,
    pub kind: String,
    pub action: String,
    pub capabilities: Vec<String>,
    pub classes: Vec<String>,
    pub tools: Vec<String>,
    pub includes: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Closure {
    pub denied: Vec<String>,
    pub approval: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SensitiveFile {
    pub id: String,
    pub path_pattern: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackgroundProcesses {
    pub per_session_cap: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Contract {
    pub background_processes: BackgroundProcesses,
    pub controls: Vec<ControlDefinition>,
    pub closure: Closure,
    pub sensitive_files: Vec<SensitiveFile>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Options {
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub short: String,
    #[serde(default)]
    pub short_value: String,
    #[serde(default)]
    pub short_optional: String,
    #[serde(default)]
    pub long: Vec<String>,
    #[serde(default)]
    pub long_value: Vec<String>,
    #[serde(default)]
    pub long_optional: Vec<String>,
    #[serde(default)]
    pub long_two_values: Vec<String>,
    #[serde(default)]
    pub numeric: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Program {
    pub name: String,
    #[serde(default)]
    pub options: Option<Options>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub denied_flags: Vec<String>,
    #[serde(default)]
    pub denied_flag_prefixes: Vec<String>,
    #[serde(default)]
    pub required_any_flag: Vec<String>,
    #[serde(default)]
    pub operands_require_any_flag: Vec<String>,
    #[serde(default)]
    pub first_operand: Vec<String>,
    #[serde(default)]
    pub max_operands: Option<usize>,
    #[serde(default)]
    pub operand_rule: Option<String>,
    #[serde(default)]
    pub subcommands: Vec<Program>,
}

impl Program {
    pub fn constrained(&self) -> bool {
        !self.denied_flags.is_empty()
            || !self.denied_flag_prefixes.is_empty()
            || !self.required_any_flag.is_empty()
            || !self.operands_require_any_flag.is_empty()
            || !self.first_operand.is_empty()
            || self.max_operands.is_some()
            || self.operand_rule.is_some()
            || !self.subcommands.is_empty()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tools {
    pub allowed: Vec<String>,
    pub allowed_unless_no_network: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Git {
    pub refused_global_flags: Vec<String>,
    pub global_options: Options,
    pub subcommands: Vec<Program>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PowerShell {
    pub cmdlets: Vec<Program>,
    pub string_methods: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Shell {
    pub posix: Vec<Program>,
    pub git: Git,
    pub powershell: PowerShell,
    pub cmd: Vec<Program>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct AllowList {
    pub tools: Tools,
    pub shell: Shell,
}

pub(super) fn contract() -> Option<&'static Contract> {
    static CONTRACT: OnceLock<Option<Contract>> = OnceLock::new();
    CONTRACT
        .get_or_init(|| serde_json::from_str(CONTRACT_TEXT).ok())
        .as_ref()
}

pub(super) fn allow_list() -> Option<&'static AllowList> {
    static LIST: OnceLock<Option<AllowList>> = OnceLock::new();
    LIST.get_or_init(|| serde_json::from_str(ALLOW_LIST_TEXT).ok())
        .as_ref()
}

pub(super) fn definition(id: &str) -> Option<&'static ControlDefinition> {
    contract()?.controls.iter().find(|control| control.id == id)
}
