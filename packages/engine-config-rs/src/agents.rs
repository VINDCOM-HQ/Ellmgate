use serde::{Deserialize, Serialize};

use crate::harness::HarnessDefinition;
use crate::models::ModelRef;
use crate::permissions::PolicyRule;

pub const BUILT_IN_AGENTS: [&str; 14] = [
    "build",
    "plan",
    "spec",
    "harness",
    "general",
    "explore",
    "orchestrator",
    "security-review",
    "code-review",
    "test-writer",
    "documentation",
    "title",
    "summary",
    "compaction",
];

pub const BUILT_IN_PRIMARY_AGENTS: [&str; 2] = ["build", "plan"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentRole {
    Primary,
    Subagent,
    Any,
}

impl AgentRole {
    pub const ALL: [&'static str; 3] = ["primary", "subagent", "any"];

    pub fn can_be_default(self) -> bool {
        matches!(self, AgentRole::Primary | AgentRole::Any)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelStrategy {
    Inherit,
    UserChoice,
    Fixed,
    Routed,
}

impl ModelStrategy {
    pub const ALL: [&'static str; 4] = ["inherit", "user_choice", "fixed", "routed"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutingConditionType {
    MessageLength,
    FileCount,
    KeywordMatch,
    AgentMode,
    ComplexityScore,
}

impl RoutingConditionType {
    pub const ALL: [&'static str; 5] = [
        "message_length",
        "file_count",
        "keyword_match",
        "agent_mode",
        "complexity_score",
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoutingOperator {
    Lt,
    Lte,
    Gt,
    Gte,
    Eq,
    Matches,
}

impl RoutingOperator {
    pub const ALL: [&'static str; 6] = ["lt", "lte", "gt", "gte", "eq", "matches"];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RoutingValue {
    Text(String),
    Number(serde_json::Number),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingCondition {
    #[serde(rename = "type")]
    pub kind: RoutingConditionType,
    pub operator: RoutingOperator,
    pub value: RoutingValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingRule {
    pub conditions: Vec<RoutingCondition>,
    pub model: ModelRef,
    pub priority: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Persona {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specialty: Option<String>,
    pub role: AgentRole,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    pub model_strategy: ModelStrategy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelRef>,
    pub routing_rules: Vec<RoutingRule>,
    pub permissions: Vec<PolicyRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<HarnessDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apps: Option<Vec<ClientAppName>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DefaultAgents {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tui: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vscode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webui: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bots: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClientApp {
    Desktop,
    Tui,
    Vscode,
    Webui,
    Bots,
}

pub type ClientAppName = ClientApp;

impl ClientApp {
    pub const ALL: [&'static str; 5] = ["desktop", "tui", "vscode", "webui", "bots"];
}

impl DefaultAgents {
    pub const KEYS: [&'static str; 6] = ["desktop", "tui", "vscode", "webui", "bots", "fallback"];

    pub fn entries(&self) -> [(&'static str, Option<&str>); 6] {
        [
            ("desktop", self.desktop.as_deref()),
            ("tui", self.tui.as_deref()),
            ("vscode", self.vscode.as_deref()),
            ("webui", self.webui.as_deref()),
            ("bots", self.bots.as_deref()),
            ("fallback", self.fallback.as_deref()),
        ]
    }

    pub fn for_client(&self, client: ClientApp) -> Option<&str> {
        let specific = match client {
            ClientApp::Desktop => self.desktop.as_deref(),
            ClientApp::Tui => self.tui.as_deref(),
            ClientApp::Vscode => self.vscode.as_deref(),
            ClientApp::Webui => self.webui.as_deref(),
            ClientApp::Bots => self.bots.as_deref(),
        };
        specific.or(self.fallback.as_deref())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EffortLevel {
    Off,
    Low,
    Medium,
    High,
    Max,
}

impl EffortLevel {
    pub const ALL: [&'static str; 5] = ["off", "low", "medium", "high", "max"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DefaultEffort {
    Auto,
    Off,
    Low,
    Medium,
    High,
    Max,
}

impl DefaultEffort {
    pub const ALL: [&'static str; 6] = ["auto", "off", "low", "medium", "high", "max"];

    pub fn level(self) -> Option<EffortLevel> {
        match self {
            DefaultEffort::Auto => None,
            DefaultEffort::Off => Some(EffortLevel::Off),
            DefaultEffort::Low => Some(EffortLevel::Low),
            DefaultEffort::Medium => Some(EffortLevel::Medium),
            DefaultEffort::High => Some(EffortLevel::High),
            DefaultEffort::Max => Some(EffortLevel::Max),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EffortPolicy {
    pub max_effort: EffortLevel,
    pub default_effort: DefaultEffort,
    pub allow_auto: bool,
}
