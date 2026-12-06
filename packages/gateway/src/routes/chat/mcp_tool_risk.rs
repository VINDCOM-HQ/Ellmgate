use std::sync::Arc;

use async_trait::async_trait;
use tokio::sync::OnceCell;
use tracing::warn;

use crate::admin::AdminClient;
use crate::advisor::{AdvisorEvaluator, HighRiskTools};
use crate::auth_context::AuthContext;
use crate::error::Result;

pub(crate) enum DestructiveMcpTools {
    Known(Vec<String>),
    Lookup {
        admin: Arc<dyn AdminClient>,
        persona_name: String,
        declared: Vec<String>,
    },
}

pub(crate) struct McpRiskAdvisor {
    inner: Arc<dyn AdvisorEvaluator>,
    source: DestructiveMcpTools,
    resolved: OnceCell<Vec<String>>,
}

pub(crate) fn reviewing_destructive_mcp(
    inner: Arc<dyn AdvisorEvaluator>,
    advisor_entitled: bool,
    source: DestructiveMcpTools,
) -> Arc<dyn AdvisorEvaluator> {
    let nothing_to_review = match &source {
        DestructiveMcpTools::Known(names) => names.is_empty(),
        DestructiveMcpTools::Lookup { declared, .. } => declared.is_empty(),
    };
    if !advisor_entitled || nothing_to_review {
        return inner;
    }
    Arc::new(McpRiskAdvisor {
        inner,
        source,
        resolved: OnceCell::new(),
    })
}

pub(crate) fn destructive_mcp_source(
    admin: &Arc<dyn AdminClient>,
    persona_name: &str,
    registry: Option<&crate::mcp::McpRegistry>,
    declared: Option<&[crate::providers::ToolDefinition]>,
) -> DestructiveMcpTools {
    match registry {
        Some(registry) => DestructiveMcpTools::Known(registry.destructive_wire_names()),
        None => DestructiveMcpTools::Lookup {
            admin: Arc::clone(admin),
            persona_name: persona_name.to_string(),
            declared: declared
                .unwrap_or_default()
                .iter()
                .map(|tool| tool.function.name.clone())
                .collect(),
        },
    }
}

async fn looked_up(
    admin: &dyn AdminClient,
    auth: &AuthContext,
    persona_name: &str,
    declared: &[String],
) -> Vec<String> {
    match admin.fetch_mcp_access(auth, persona_name).await {
        Ok(access) => crate::mcp::destructive_wire_names_in(&access)
            .into_iter()
            .filter(|name| {
                declared
                    .iter()
                    .any(|declared| declared.eq_ignore_ascii_case(name))
            })
            .collect(),
        Err(error) => {
            warn!(
                event = "advisor_mcp_severity",
                error = %error,
                "the MCP tool severities could not be read, so only built-in high-risk tools are reviewed"
            );
            Vec::new()
        }
    }
}

impl McpRiskAdvisor {
    async fn destructive(&self, auth: &AuthContext) -> &[String] {
        self.resolved
            .get_or_init(|| async {
                match &self.source {
                    DestructiveMcpTools::Known(names) => names.clone(),
                    DestructiveMcpTools::Lookup {
                        admin,
                        persona_name,
                        declared,
                    } => looked_up(admin.as_ref(), auth, persona_name, declared).await,
                }
            })
            .await
    }

    async fn is_destructive_mcp(&self, auth: &AuthContext, tool: &str) -> bool {
        HighRiskTools::default()
            .with_destructive_mcp(self.destructive(auth).await)
            .is_destructive_mcp(tool)
    }
}

#[async_trait]
impl AdvisorEvaluator for McpRiskAdvisor {
    async fn evaluate(&self, auth: &AuthContext, tool: &str, arguments: &str) -> Result<()> {
        if self.is_destructive_mcp(auth, tool).await {
            return self
                .inner
                .evaluate_destructive_mcp(auth, tool, arguments)
                .await;
        }
        self.inner.evaluate(auth, tool, arguments).await
    }

    async fn evaluate_destructive_mcp(
        &self,
        auth: &AuthContext,
        tool: &str,
        arguments: &str,
    ) -> Result<()> {
        self.inner
            .evaluate_destructive_mcp(auth, tool, arguments)
            .await
    }

    async fn high_risk_tools(&self, auth: &AuthContext) -> HighRiskTools {
        let reviewed = self.inner.high_risk_tools(auth).await;
        reviewed.with_destructive_mcp(self.destructive(auth).await)
    }
}

#[cfg(test)]
#[path = "mcp_tool_risk_tests.rs"]
mod tests;
