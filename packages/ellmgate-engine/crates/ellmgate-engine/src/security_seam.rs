use std::collections::BTreeSet;
use std::sync::OnceLock;

use ellmgate_platform_log::hygiene;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PromptPreflight {
    Proceed,
    Block(PreflightBlock),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreflightBlock {
    PolicyUnreadable,
    Findings(Vec<BlockedFinding>),
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedFinding {
    pub kind: String,
    pub severity: String,
    pub line: usize,
    pub occurrences: usize,
}

impl PreflightBlock {
    pub(crate) const fn reason(&self) -> &'static str {
        match self {
            Self::PolicyUnreadable => "policy_unreadable",
            Self::Findings(_) => "findings",
        }
    }

    pub(crate) fn api_error(&self) -> crate::api_errors::ApiError {
        let error = crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::DlpBlocked)
            .with_detail("reason", Value::String(String::from(self.reason())));
        match self {
            Self::PolicyUnreadable => error,
            Self::Findings(findings) => error.with_detail(
                "findings",
                serde_json::to_value(findings).unwrap_or_else(|_| Value::Array(Vec::new())),
            ),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolicySource {
    ManagedConfig,
    BotWorker,
}

#[must_use]
pub fn policy_source() -> PolicySource {
    if crate::bot_seam::hooks().active() {
        PolicySource::BotWorker
    } else {
        PolicySource::ManagedConfig
    }
}

pub trait SecurityHooks: Send + Sync {
    fn prompt_preflight(&self, directory: &str, session_id: &str, input: &Value)
    -> PromptPreflight;
    fn memory_rejection(&self, text: &str, config: &Value) -> Option<String>;
    fn redact_tool_output(&self, output: String) -> String;
}

pub struct CommunitySecurityHooks;

impl SecurityHooks for CommunitySecurityHooks {
    fn prompt_preflight(
        &self,
        _directory: &str,
        _session_id: &str,
        _input: &Value,
    ) -> PromptPreflight {
        PromptPreflight::Proceed
    }

    fn memory_rejection(&self, _text: &str, _config: &Value) -> Option<String> {
        None
    }

    fn redact_tool_output(&self, output: String) -> String {
        output
    }
}

pub fn memory_rejection(text: &str, config: &Value) -> Option<String> {
    credential_floor_rejection(text).or_else(|| hooks().memory_rejection(text, config))
}

pub fn credential_floor_rejection(text: &str) -> Option<String> {
    if !hygiene::contains_credential(text) {
        return None;
    }
    let labels: BTreeSet<String> = hygiene::detect(text)
        .into_iter()
        .map(|finding| finding.pattern)
        .collect();
    let noun = if labels.len() == 1 {
        "Possible credential"
    } else {
        "Possible credentials"
    };
    let listed: Vec<String> = labels.into_iter().collect();
    Some(format!("{noun} in this note: {}.", listed.join(", ")))
}

static COMMUNITY: CommunitySecurityHooks = CommunitySecurityHooks;
static HOOKS: OnceLock<&'static dyn SecurityHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn SecurityHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

#[cfg(test)]
thread_local! {
    static SCOPED: std::cell::Cell<Option<&'static dyn SecurityHooks>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(test)]
pub(crate) struct HooksScope(Option<&'static dyn SecurityHooks>);

#[cfg(test)]
impl HooksScope {
    pub(crate) fn enter(hooks: &'static dyn SecurityHooks) -> Self {
        Self(SCOPED.with(|scoped| scoped.replace(Some(hooks))))
    }
}

#[cfg(test)]
impl Drop for HooksScope {
    fn drop(&mut self) {
        SCOPED.with(|scoped| scoped.set(self.0));
    }
}

pub fn hooks() -> &'static dyn SecurityHooks {
    #[cfg(test)]
    if let Some(scoped) = SCOPED.with(std::cell::Cell::get) {
        return scoped;
    }
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "security_seam_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "security_seam_route_tests.rs"]
mod route_tests;
