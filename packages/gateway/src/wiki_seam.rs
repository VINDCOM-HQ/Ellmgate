use async_trait::async_trait;
use serde::Serialize;
use uuid::Uuid;

use std::collections::HashMap;

use crate::admin::{AdminClient, LicenseStatus, PermissionRule, PersonaPermissions};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::db::Db;
use crate::error::Result;
use crate::providers::{ChatMessage, MessageRole, ToolCall};

use ellmgate_gateway_api::wiki::{
    SessionMemoryConsentView, SetSessionMemoryConsentRequest, WikiRetrieval, WikiSectionList,
};

pub fn strip_enterprise_wiki_context_messages(messages: Vec<ChatMessage>) -> Vec<ChatMessage> {
    messages
        .into_iter()
        .filter(|message| {
            !(message.role == MessageRole::System
                && message.content.contains("<enterprise-wiki-context>"))
        })
        .collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct WikiInjectMeta {
    #[serde(rename = "sectionKey")]
    pub section_key: String,
    pub heading: String,
    pub classification: String,
    pub maturity: String,
    #[serde(rename = "revisionId", skip_serializing_if = "Option::is_none")]
    pub revision_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct WikiContextFetch {
    pub block: String,
    pub sections: Vec<WikiInjectMeta>,
    pub audit_id: Option<String>,
    pub query: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct EvidenceFileRef {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub file_type: Option<String>,
    #[serde(rename = "sourceRef", skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub classification: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connector: Option<String>,
    #[serde(rename = "usedInAnswer", skip_serializing_if = "Option::is_none")]
    pub used_in_answer: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub citation: Option<String>,
}

#[derive(Clone, Debug)]
pub struct SessionEvidencePublish {
    pub session_id: Uuid,
    pub request_id: Uuid,
    pub user_content: Option<String>,
    pub assistant_content: Option<String>,
    pub tool_calls: Vec<ToolCall>,
    pub history: Vec<ChatMessage>,
    pub model_id: String,
    pub provider_id: String,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub duration_ms: u64,
    pub started_at_ms: i64,
    pub completed_at_ms: i64,
    pub injected_wiki: Vec<WikiInjectMeta>,
    pub retrieval_query: Option<String>,
    pub retrieval_audit_id: Option<String>,
    pub files: Vec<EvidenceFileRef>,
}

const DENY: &str = "deny";
const WILDCARD: &str = "*";

fn rule_denies(rule: &PermissionRule) -> bool {
    match rule {
        PermissionRule::Action(action) => action == DENY,
        PermissionRule::Patterns(patterns) => {
            patterns.get(WILDCARD).is_some_and(|action| action == DENY)
        }
    }
}

#[must_use]
pub fn persona_permits_tool(permission: &PersonaPermissions, tool: &str) -> bool {
    match permission.get(tool) {
        Some(rule) => !rule_denies(rule),
        None => permission
            .get(WILDCARD)
            .is_none_or(|rule| !rule_denies(rule)),
    }
}

#[must_use]
pub fn persona_permits_search(persona: Option<&PersonaPermissions>, search_tool: &str) -> bool {
    persona.is_some_and(|permission| persona_permits_tool(permission, search_tool))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WikiParticipation {
    pub persona_permits: bool,
    pub declined: bool,
}

impl WikiParticipation {
    #[must_use]
    pub fn for_turn(
        search_tool: Option<&str>,
        persona: Option<&PersonaPermissions>,
        tool_preferences: &HashMap<String, bool>,
    ) -> Self {
        let Some(tool) = search_tool else {
            return Self {
                persona_permits: false,
                declined: false,
            };
        };
        Self {
            persona_permits: persona_permits_search(persona, tool),
            declined: tool_preferences.get(tool) == Some(&false),
        }
    }
}

#[derive(Clone, Copy)]
pub struct WikiContextQuery<'a> {
    pub participation: WikiParticipation,
    pub authed: &'a AuthContext,
    pub admin: &'a dyn AdminClient,
    pub session_id: Uuid,
    pub request_id: Uuid,
    pub query: &'a str,
    pub model_id: Option<&'a str>,
}

#[derive(Clone, Copy)]
pub struct WikiCaller<'a> {
    pub authed: &'a AuthedUser,
    pub admin: &'a dyn AdminClient,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WikiSectionsPage<'a> {
    pub page_slug: Option<&'a str>,
    pub limit: u32,
    pub cursor: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WikiRetrievalRequest<'a> {
    pub query: &'a str,
    pub limit: u32,
}

pub struct MemoryConsentRequest<'a> {
    pub caller: WikiCaller<'a>,
    pub db: Db,
    pub session_id: Uuid,
}

#[async_trait]
pub trait WikiExtension: Send + Sync + 'static {
    fn licensed(&self, license: &LicenseStatus) -> bool;

    fn license_feature(&self) -> &'static str;

    fn search_tool(&self) -> &'static str;

    async fn fetch_context(&self, query: WikiContextQuery<'_>) -> Option<WikiContextFetch>;

    async fn publish_session_evidence(
        &self,
        authed: &AuthContext,
        admin: &dyn AdminClient,
        input: SessionEvidencePublish,
    );

    async fn list_sections(
        &self,
        caller: WikiCaller<'_>,
        page: WikiSectionsPage<'_>,
    ) -> Result<WikiSectionList>;

    async fn retrieve(
        &self,
        caller: WikiCaller<'_>,
        request: WikiRetrievalRequest<'_>,
    ) -> Result<WikiRetrieval>;

    async fn set_memory_consent(
        &self,
        request: MemoryConsentRequest<'_>,
        body: SetSessionMemoryConsentRequest,
    ) -> Result<SessionMemoryConsentView>;

    async fn get_memory_consent(
        &self,
        request: MemoryConsentRequest<'_>,
    ) -> Result<SessionMemoryConsentView>;
}

#[cfg(test)]
#[path = "wiki_seam_tests.rs"]
mod tests;
