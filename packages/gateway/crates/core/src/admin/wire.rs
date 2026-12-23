use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{ResolvedDeclarativeWire, SkillContent};
use crate::mcp::ResolvedMcpServer;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DataEnvelope<T> {
    pub data: T,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenHashRequest<'a> {
    pub token_hash: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfRotateRequest<'a> {
    pub token_hash: &'a str,
    pub overlap_seconds: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntegrationKeyValidation {
    pub key_id: uuid::Uuid,
    pub tenant_id: String,
    pub acting_user_id: String,
    pub agent_registration_id: Option<uuid::Uuid>,
    pub role_ids: Vec<uuid::Uuid>,
    pub label: String,
    pub allowed_model_ids: Vec<String>,
    pub rate_limit_rpm: Option<u32>,
    pub ip_allowlist: Vec<String>,
    pub mcp_server_names: Vec<String>,
    pub allow_client_declared_tools: bool,
    #[serde(default)]
    pub client_execution_rules: super::ClientExecutionRules,
    #[serde(default = "plants_canary_tokens_by_default")]
    pub plant_canary_tokens: bool,
}

const fn plants_canary_tokens_by_default() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectIdentityRequest<'a> {
    pub external_subject_id: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubjectIdentityMatchedOn {
    UserId,
    IdpUserId,
    EntraObjectId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SubjectIdentityMatch {
    pub subject_id: uuid::Uuid,
    pub matched_on: SubjectIdentityMatchedOn,
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct PolicyEvaluateRequest<'a> {
    pub prompt: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstructionsResponse {
    pub instructions: Vec<String>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct NamesRequest<'a> {
    pub names: &'a [String],
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillsResolveResponse {
    pub skills: Vec<SkillContent>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeclarativePluginsResolveResponse {
    pub plugins: Vec<ResolvedDeclarativeWire>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpServersResolveResponse {
    pub servers: Vec<ResolvedMcpServer>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpToolAllowlist {
    pub empty: bool,
    pub policy_version: String,
    pub allowlist_entries: Vec<String>,
    #[serde(default)]
    pub blocklist_entries: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderCredential {
    pub api_key: String,
    #[serde(default)]
    pub ollama_transport: crate::providers::OllamaTransport,
    #[serde(default)]
    pub ollama_context_tokens: Option<u32>,
    #[serde(default)]
    pub ollama_ca_pem: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_version: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentToolKind {
    Function,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentToolFunction {
    pub name: String,
    pub description: String,
    pub parameters: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentToolDefinition {
    #[serde(rename = "type")]
    pub kind: AgentToolKind,
    pub function: AgentToolFunction,
    #[serde(rename = "policyRules")]
    pub policy_rules: Vec<super::ManagedToolPolicyRule>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolCallRequest<'a> {
    pub tool: &'a str,
    pub arguments: &'a str,
    pub persona_name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_id: Option<&'a str>,
}

impl<'a> AgentToolCallRequest<'a> {
    #[must_use]
    pub fn new(
        tool: &'a str,
        arguments: &'a str,
        persona_name: &'a str,
        provider_id: Option<&'a str>,
        model_id: Option<&'a str>,
    ) -> Self {
        let present = |value: Option<&'a str>| value.filter(|text| !text.trim().is_empty());
        Self {
            tool,
            arguments,
            persona_name: persona_name.trim(),
            provider_id: present(provider_id),
            model_id: present(model_id),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentToolCallResponse {
    pub output: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskResolutionRequest<'a> {
    pub arguments: &'a str,
    pub persona_name: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AgentTaskPlan {
    pub subagent_type: String,
    pub system_prompt: String,
    pub user_content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaCheckRequest<'a> {
    pub model_id: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UsageRecorded {
    pub duplicate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptedCount {
    pub accepted: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartialAcceptance {
    pub accepted: u64,
    pub rejected: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RejectedIssue {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RejectedEntry {
    pub index: u64,
    pub issues: Vec<RejectedIssue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EntryAcceptance {
    pub accepted: u64,
    pub rejected: Vec<RejectedEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct EventBatch<'a, T> {
    pub events: &'a [T],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObservedCatalogueStatus {
    Pending,
    Synced,
    Error,
    AwaitingCredential,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObservedServerInfo {
    pub name: Option<String>,
    pub version: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObservedCatalogue {
    pub mcp_server_id: String,
    pub status: ObservedCatalogueStatus,
    pub catalogue_version: u64,
    pub catalogue_hash: Option<String>,
    pub protocol_version: String,
    pub server_info: ObservedServerInfo,
    pub tool_count: u64,
    pub approved_tool_count: u64,
    pub blocked_tool_count: u64,
    pub pending_tool_count: u64,
    pub drifted_tool_count: u64,
    pub last_synced_at: Option<String>,
}
