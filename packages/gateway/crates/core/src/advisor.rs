use async_trait::async_trait;
use axum::http::StatusCode;

use crate::auth_context::AuthContext;
use crate::error::Result;
use crate::service_refusal::ServiceRefusal;

pub const ADVISOR_BLOCKED_CODE: &str = "advisor_blocked";
pub const ADVISOR_BLOCKED_MESSAGE: &str =
    "The safety advisor blocked a tool call in this reply, so the request was not completed.";
pub const ADVISOR_BLOCKED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::UNPROCESSABLE_ENTITY,
    ADVISOR_BLOCKED_CODE,
    ADVISOR_BLOCKED_MESSAGE,
);

pub const ADVISOR_UNAVAILABLE_CODE: &str = "advisor_unavailable";
pub const ADVISOR_UNAVAILABLE_MESSAGE: &str = "The safety advisor could not review a tool call in this reply, so the request was not completed. Try again shortly.";
pub const ADVISOR_UNAVAILABLE: ServiceRefusal = ServiceRefusal::new(
    StatusCode::SERVICE_UNAVAILABLE,
    ADVISOR_UNAVAILABLE_CODE,
    ADVISOR_UNAVAILABLE_MESSAGE,
);

#[async_trait]
pub trait AdvisorEvaluator: Send + Sync + 'static {
    async fn evaluate(&self, auth: &AuthContext, tool: &str, arguments: &str) -> Result<()>;

    async fn evaluate_destructive_mcp(
        &self,
        _auth: &AuthContext,
        _tool: &str,
        _arguments: &str,
    ) -> Result<()> {
        Ok(())
    }

    async fn high_risk_tools(&self, _auth: &AuthContext) -> HighRiskTools {
        HighRiskTools::default()
    }
}

pub struct NoOpAdvisor;

#[async_trait]
impl AdvisorEvaluator for NoOpAdvisor {
    async fn evaluate(&self, _auth: &AuthContext, _tool: &str, _arguments: &str) -> Result<()> {
        Ok(())
    }
}

pub const DEFAULT_HIGH_RISK_TOOLS: [&str; 9] = [
    "bash",
    "shell",
    "run_command",
    "write",
    "edit",
    "multiedit",
    "apply_patch",
    "delete",
    "office_write",
];

const MAX_EXTRA_HIGH_RISK_TOOLS: usize = 256;
const MAX_HIGH_RISK_TOOL_NAME_LEN: usize = 128;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HighRiskTools {
    extra: Vec<String>,
    destructive_mcp: Vec<String>,
}

impl HighRiskTools {
    #[must_use]
    pub fn with_extra<I, S>(names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let extra = names
            .into_iter()
            .map(|name| name.as_ref().trim().to_ascii_lowercase())
            .filter(|name| !name.is_empty() && name.len() <= MAX_HIGH_RISK_TOOL_NAME_LEN)
            .take(MAX_EXTRA_HIGH_RISK_TOOLS)
            .collect();
        Self {
            extra,
            destructive_mcp: Vec::new(),
        }
    }

    #[must_use]
    pub fn with_destructive_mcp(self, names: &[String]) -> Self {
        Self {
            destructive_mcp: names
                .iter()
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty())
                .collect(),
            ..self
        }
    }

    #[must_use]
    pub fn is_destructive_mcp(&self, tool: &str) -> bool {
        let tool = tool.trim();
        self.destructive_mcp
            .iter()
            .any(|name| tool.eq_ignore_ascii_case(name))
    }

    #[must_use]
    pub fn contains(&self, tool: &str) -> bool {
        let tool = tool.trim();
        DEFAULT_HIGH_RISK_TOOLS
            .iter()
            .any(|name| tool.eq_ignore_ascii_case(name))
            || self
                .extra
                .iter()
                .any(|name| tool.eq_ignore_ascii_case(name))
            || self.is_destructive_mcp(tool)
    }
}

pub fn is_high_risk_tool(tool: &str) -> bool {
    HighRiskTools::default().contains(tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_high_risk_tools_only() {
        assert!(is_high_risk_tool("bash"));
        assert!(is_high_risk_tool("write"));
        assert!(is_high_risk_tool("delete"));
        assert!(!is_high_risk_tool("read"));
        assert!(!is_high_risk_tool("grep"));
    }

    #[test]
    fn every_contract_default_matches_case_insensitively() {
        for name in DEFAULT_HIGH_RISK_TOOLS {
            assert!(is_high_risk_tool(name));
            assert!(is_high_risk_tool(&name.to_ascii_uppercase()));
        }
        assert!(is_high_risk_tool("Bash"));
        assert!(is_high_risk_tool("MultiEdit"));
        assert!(is_high_risk_tool(" Office_Write "));
        assert!(!is_high_risk_tool("bash_history_reader"));
    }

    #[test]
    fn an_advisor_block_is_a_policy_refusal_that_invites_no_retry() {
        assert_eq!(ADVISOR_BLOCKED.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(ADVISOR_BLOCKED.code(), ADVISOR_BLOCKED_CODE);
        assert_eq!(ADVISOR_BLOCKED.retry_after_seconds(), None);
        assert!(!ADVISOR_BLOCKED.status().is_server_error());
    }

    #[test]
    fn an_advisor_that_cannot_review_is_a_retryable_outage() {
        assert_eq!(
            ADVISOR_UNAVAILABLE.status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(ADVISOR_UNAVAILABLE.code(), ADVISOR_UNAVAILABLE_CODE);
        assert!(ADVISOR_UNAVAILABLE.retry_after_seconds().is_some());
    }

    #[test]
    fn advisor_refusal_text_is_fixed_and_plain() {
        for message in [ADVISOR_BLOCKED_MESSAGE, ADVISOR_UNAVAILABLE_MESSAGE] {
            assert!(!message.contains('\u{2014}') && !message.contains('\u{2013}'));
            assert!(!message.contains("WARNING"));
        }
    }

    #[test]
    fn the_console_list_extends_but_never_shrinks_the_defaults() {
        let tools = HighRiskTools::with_extra(["Deploy_Prod", "  ", "kubectl"]);
        assert!(tools.contains("deploy_prod"));
        assert!(tools.contains("KUBECTL"));
        assert!(tools.contains("bash"));
        assert!(!tools.contains("read"));
        assert!(!HighRiskTools::with_extra(Vec::<String>::new()).contains("kubectl"));
    }

    #[test]
    fn destructive_mcp_tools_join_the_reviewed_set_without_replacing_it() {
        let tools = HighRiskTools::with_extra(["deploy_prod"])
            .with_destructive_mcp(&[String::from("lookup_purge"), String::from(" ")]);
        assert!(tools.contains("lookup_purge"));
        assert!(tools.is_destructive_mcp("Lookup_Purge"));
        assert!(!tools.is_destructive_mcp("deploy_prod"));
        assert!(tools.contains("deploy_prod"));
        assert!(tools.contains("bash"));
        assert!(!tools.contains("lookup_find"));
    }

    #[tokio::test]
    async fn the_community_advisor_lets_destructive_mcp_tools_through() {
        let auth = AuthContext::for_test(
            crate::ids::TenantId::new(uuid::Uuid::new_v4()),
            crate::ids::UserId::new(uuid::Uuid::new_v4()),
        );
        assert!(
            NoOpAdvisor
                .evaluate_destructive_mcp(&auth, "lookup_purge", "{}")
                .await
                .is_ok()
        );
    }
}
