use std::collections::HashMap;
use std::sync::Arc;

use sha2::{Digest, Sha256};
use tracing::warn;

use crate::admin::{AdminClient, ManagedAgentTool, PersonaPermissions};
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::managed_tool_policy::ManagedToolPolicy;
use crate::mcp::{self, McpRegistry};
use crate::persona_tool_rules::PersonaToolRules;
use crate::providers::{ToolDefinition, ToolFunction};
use crate::ratelimit::RateLimiter;
use crate::routes::chat::key_tool_allowlist::{KeyToolAllowance, offered_tools};
use crate::tool_approval::audit::ApprovalAuditSink;
use crate::tool_approval::gate::{ApprovalChannel, TurnApprovals};
use crate::web::request::{parse_fetch_request, parse_search_request};
use crate::web::{WebCaller, WebError};
use ellmgate_gateway_api::web::WebFetchResponse;

pub const WEB_SEARCH_TOOL: &str = "websearch";
pub const WEB_FETCH_TOOL: &str = "webfetch";
pub const TASK_TOOL: &str = "task";

pub type SharedAgentToolRegistry = Arc<AgentToolRegistry>;

pub struct AgentToolAttribution {
    pub persona_name: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
}

pub struct AgentToolSources {
    pub mcp: Option<Arc<McpRegistry>>,
    pub declarative: Option<Arc<crate::declarative::DeclarativeRegistry>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolNarrowing {
    pub offered: usize,
    pub retained: usize,
}

pub struct AgentToolRegistry {
    mcp: Option<Arc<McpRegistry>>,
    declarative: Option<Arc<crate::declarative::DeclarativeRegistry>>,
    managed: Vec<ToolDefinition>,
    managed_policy: ManagedToolPolicy,
    allowance: Option<KeyToolAllowance>,
    persona: PersonaApproval,
    admin: Arc<dyn AdminClient>,
    rate_limiter: RateLimiter,
    auth: AuthContext,
    persona_name: String,
    provider_id: Option<String>,
    model_id: Option<String>,
}

impl AgentToolRegistry {
    pub async fn build(
        admin: Arc<dyn AdminClient>,
        rate_limiter: RateLimiter,
        auth: AuthContext,
        attribution: AgentToolAttribution,
        sources: AgentToolSources,
    ) -> Self {
        let AgentToolAttribution {
            persona_name,
            provider_id,
            model_id,
        } = attribution;
        let AgentToolSources { mcp, declarative } = sources;
        let managed_tools = managed_tools(admin.as_ref(), &auth, &persona_name).await;
        let managed_policy = ManagedToolPolicy::from_tools(&managed_tools);
        let managed = managed_tools_to_definitions(managed_tools);

        Self {
            mcp,
            declarative,
            managed,
            managed_policy,
            allowance: None,
            persona: PersonaApproval::default(),
            admin,
            rate_limiter,
            auth,
            persona_name,
            provider_id,
            model_id,
        }
    }

    pub fn is_empty(&self) -> bool {
        if self.allowance.is_some() {
            return self.tool_definitions().is_empty();
        }
        self.managed.is_empty()
            && self.mcp.as_ref().is_none_or(|registry| registry.is_empty())
            && self
                .declarative
                .as_ref()
                .is_none_or(|registry| registry.is_empty())
    }

    pub fn has_managed_tools(&self) -> bool {
        !self.managed.is_empty()
    }

    pub fn apply_tool_preferences(&mut self, preferences: &HashMap<String, bool>) {
        if preferences.is_empty() {
            return;
        }
        self.managed
            .retain(|tool| tool_preference_enabled(&tool.function.name, preferences));
    }

    pub fn apply_persona_permissions(&mut self, permission: &PersonaPermissions) {
        self.persona.rules = Some(PersonaToolRules::from_permissions(permission));
    }

    #[must_use]
    pub fn approval_fingerprint(&self) -> String {
        approval_fingerprint(self.persona.rules.as_ref(), &self.managed_policy)
    }

    pub fn enable_approvals(
        &mut self,
        approvals: Option<TurnApprovals>,
        audit: Arc<dyn ApprovalAuditSink>,
    ) {
        self.persona.approvals = approvals.map(Arc::new);
        self.persona.audit = Some(audit);
    }

    pub(crate) fn restrict_to(&mut self, allowance: KeyToolAllowance) -> ToolNarrowing {
        let offered = self.tool_definitions().len();
        self.managed
            .retain(|tool| allowance.permits(&tool.function.name));
        self.allowance = Some(allowance);
        ToolNarrowing {
            offered,
            retained: self.tool_definitions().len(),
        }
    }

    pub fn managed_tool_names(&self) -> Vec<String> {
        self.managed
            .iter()
            .map(|tool| tool.function.name.clone())
            .collect()
    }

    pub fn tool_definitions(&self) -> Vec<ToolDefinition> {
        let mut tools = self.managed.clone();
        if let Some(registry) = &self.mcp {
            tools.extend(registry.tool_definitions());
        }
        if let Some(registry) = &self.declarative {
            tools.extend(registry.tool_definitions());
        }
        offered_tools(tools, self.allowance.as_ref())
    }

    pub fn is_mcp_tool(&self, wire_name: &str) -> bool {
        self.mcp
            .as_ref()
            .is_some_and(|registry| registry.find_tool(wire_name).is_some())
    }

    pub async fn call_tool(
        &self,
        wire_name: &str,
        arguments: &str,
        channel: Option<&dyn ApprovalChannel>,
    ) -> anyhow::Result<String> {
        authorise_listed(self.allowance.as_ref(), wire_name)?;
        if let Some(registry) = &self.mcp
            && let Some(spec) = registry.find_tool(wire_name)
        {
            let server_name = spec.server_name.clone();
            self.persona
                .authorise(
                    PersonaCall {
                        wire_name,
                        arguments,
                        server_name: &server_name,
                        session_offer: registry.offers_session_approval(wire_name),
                    },
                    channel,
                )
                .await?;
            self.guard_web_arguments(arguments).await?;
            return self.call_mcp_tool(registry, wire_name, arguments).await;
        }

        if let Some(registry) = &self.declarative
            && let Some(plugin_name) = registry.plugin_name(wire_name)
        {
            self.persona
                .authorise(
                    PersonaCall {
                        wire_name,
                        arguments,
                        server_name: plugin_name,
                        session_offer: false,
                    },
                    channel,
                )
                .await?;
            self.guard_web_arguments(arguments).await?;
            let executor = crate::declarative::ReqwestExecutor::new();
            return registry.call_tool(wire_name, arguments, &executor).await;
        }

        if !self.offers_managed_tool(wire_name) {
            return Err(anyhow::anyhow!("{}", not_offered_message(wire_name)));
        }
        let policy = self.managed_policy.gate(wire_name, arguments)?;
        self.persona
            .authorise_with(PersonaCall::managed(wire_name, arguments), policy, channel)
            .await?;

        if self.runs_managed_web_tool(wire_name) {
            return self
                .call_web_tool(wire_name, arguments)
                .await
                .map_err(anyhow::Error::new);
        }

        self.admin
            .call_agent_tool(
                &self.auth,
                wire_name,
                arguments,
                self.persona_name.as_str(),
                self.provider_id.as_deref(),
                self.model_id.as_deref(),
            )
            .await
            .map_err(gateway_tool_error_to_anyhow)
    }

    async fn call_mcp_tool(
        &self,
        registry: &McpRegistry,
        wire_name: &str,
        arguments: &str,
    ) -> anyhow::Result<String> {
        let started_at = chrono::Utc::now();
        let started = std::time::Instant::now();
        let called = registry.call_tool_detailed(wire_name, arguments).await;
        if let Some(target) = registry.capture_target(wire_name) {
            mcp::capture::spawn_agentic_capture(
                self.admin.clone(),
                self.rate_limiter.clone(),
                self.auth.clone(),
                mcp::capture::McpCallObservation {
                    target,
                    surface: gateway_core::mcp_tool_call_capture::McpCallSurface::Agentic,
                    started_at,
                    duration: started.elapsed(),
                    arguments: arguments.to_string(),
                    arguments_redacted: false,
                    outcome: called.clone(),
                    request_id: crate::request_correlation::current_request_id(),
                    session_id: None,
                },
            );
        }
        called
            .map(|outcome| outcome.text)
            .map_err(anyhow::Error::from)
    }

    async fn guard_web_arguments(&self, arguments: &str) -> anyhow::Result<()> {
        crate::web::tool_args::guard_tool_arguments(
            &self.admin,
            self.auth.tenant(),
            self.auth.user(),
            arguments,
        )
        .await
        .map_err(anyhow::Error::new)
    }

    pub fn runs_managed_web_tool(&self, wire_name: &str) -> bool {
        let declarative = self
            .declarative
            .as_ref()
            .is_some_and(|registry| registry.find_tool(wire_name));
        dispatches_to_managed_web_tool(self.is_mcp_tool(wire_name), declarative, wire_name)
    }

    fn offers_managed_tool(&self, name: &str) -> bool {
        managed_tool_offered(&self.managed, name)
    }

    async fn call_web_tool(&self, wire_name: &str, arguments: &str) -> Result<String, WebError> {
        if !self.offers_managed_tool(wire_name) {
            return Err(WebError::invalid("name", not_offered_message(wire_name)));
        }
        let raw = if arguments.trim().is_empty() {
            "{}"
        } else {
            arguments
        };
        let service = crate::web::service();
        if wire_name == WEB_SEARCH_TOOL {
            let request = parse_search_request(raw.as_bytes())?;
            return Ok(service.search(&self.web_caller(), request).await?.text);
        }
        let request = parse_fetch_request(raw.as_bytes())?;
        let response = service.fetch(&self.web_caller(), request).await?;
        Ok(render_fetch_for_model(&response))
    }

    fn web_caller(&self) -> WebCaller<'_> {
        WebCaller {
            admin: &self.admin,
            rate_limiter: &self.rate_limiter,
            authed: &self.auth,
        }
    }

    pub async fn call_task_tool_streaming(
        &self,
        arguments: &str,
        delta_tx: tokio::sync::mpsc::UnboundedSender<String>,
        channel: Option<&dyn ApprovalChannel>,
    ) -> anyhow::Result<String> {
        authorise_listed(self.allowance.as_ref(), TASK_TOOL)?;
        if !self.offers_managed_tool(TASK_TOOL) {
            return Err(anyhow::anyhow!("{}", not_offered_message(TASK_TOOL)));
        }
        let policy = self.managed_policy.gate(TASK_TOOL, arguments)?;
        self.persona
            .authorise_with(PersonaCall::managed(TASK_TOOL, arguments), policy, channel)
            .await?;
        self.admin
            .call_agent_tool_task_stream(
                &self.auth,
                arguments,
                self.persona_name.as_str(),
                self.provider_id.as_deref(),
                self.model_id.as_deref(),
                delta_tx,
            )
            .await
            .map_err(gateway_tool_error_to_anyhow)
    }
}

fn approval_fingerprint(persona: Option<&PersonaToolRules>, policy: &ManagedToolPolicy) -> String {
    let persona = persona.cloned().unwrap_or_default().fingerprint();
    let mut hasher = Sha256::new();
    hasher.update(persona.as_bytes());
    hasher.update([0x1f]);
    hasher.update(policy.fingerprint().as_bytes());
    hex::encode(hasher.finalize())
}

fn authorise_listed(allowance: Option<&KeyToolAllowance>, wire_name: &str) -> anyhow::Result<()> {
    match allowance {
        Some(allowance) if !allowance.permits(wire_name) => {
            warn!(
                tool = %wire_name,
                "tool call refused: the tool is not on the integration key tool allowlist"
            );
            Err(anyhow::anyhow!("{}", not_offered_message(wire_name)))
        }
        _ => Ok(()),
    }
}

fn dispatches_to_managed_web_tool(is_mcp: bool, is_declarative: bool, wire_name: &str) -> bool {
    !is_mcp && !is_declarative && (wire_name == WEB_SEARCH_TOOL || wire_name == WEB_FETCH_TOOL)
}

fn managed_tool_offered(managed: &[ToolDefinition], name: &str) -> bool {
    managed.iter().any(|tool| tool.function.name == name)
}

fn not_offered_message(wire_name: &str) -> String {
    format!("The {wire_name} tool is not available in this conversation.")
}

pub fn render_fetch_for_model(response: &WebFetchResponse) -> String {
    let header = format!("{} ({})", response.url, response.content_type);
    let body = format!("{header}\n\n{}", response.content);
    if response.truncated {
        return format!("{body}\n\nThe page was truncated: only part of its content is shown.");
    }
    body
}

fn gateway_tool_error_to_anyhow(error: GatewayError) -> anyhow::Error {
    match error {
        GatewayError::Internal(err) => err,
        other => anyhow::Error::from(other),
    }
}

pub fn max_agentic_steps() -> u32 {
    mcp::max_agentic_steps()
}

pub(crate) async fn managed_tools(
    admin: &dyn AdminClient,
    auth: &AuthContext,
    persona_name: &str,
) -> Vec<ManagedAgentTool> {
    if !crate::delegation_scope::managed_tools_allowed(auth.delegation()) {
        return Vec::new();
    }
    match admin.fetch_agent_tools(auth, persona_name).await {
        Ok(tools) => tools,
        Err(error) => {
            warn!(error = %error, "managed agent tools fetch failed, continuing without them");
            Vec::new()
        }
    }
}

fn managed_tools_to_definitions(tools: Vec<ManagedAgentTool>) -> Vec<ToolDefinition> {
    tools
        .into_iter()
        .map(|tool| ToolDefinition {
            r#type: "function".to_string(),
            function: ToolFunction {
                name: tool.name,
                description: Some(tool.description),
                parameters: tool.parameters,
            },
        })
        .collect()
}

fn tool_preference_enabled(tool_name: &str, preferences: &HashMap<String, bool>) -> bool {
    let preference_key = match tool_name {
        "websearch" => "web_search",
        _ => tool_name,
    };
    preferences
        .get(preference_key)
        .or_else(|| preferences.get(tool_name))
        .copied()
        .unwrap_or(true)
}

#[path = "agent_tools_persona.rs"]
mod persona;

pub(crate) use persona::{PersonaApproval, PersonaCall};

#[cfg(test)]
#[path = "agent_tools_bot_tests.rs"]
mod bot_tests;

#[cfg(test)]
#[path = "agent_tools_offered_tests.rs"]
mod offered_tests;

#[cfg(test)]
#[path = "agent_tools_persona_tests.rs"]
mod persona_tests;
