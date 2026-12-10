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
use crate::tool_policy::{CallerToolPolicy, GatewayTool, GatewayToolKind, ToolEffect};
use crate::tool_policy_gate::{
    ContentFetchGuard, GatedCall, PolicyHops, WebAccessCall, gate_call, web_access_block,
};
use crate::web::request::{FetchRequest, SearchRequest, parse_fetch_request, parse_search_request};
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
    subagent: Option<crate::subagent_model::SubagentModelScope>,
    tool_policy: Option<CallerToolPolicy>,
    tools_unavailable: bool,
    task_budget: crate::subagent_model::TaskCallBudget,
    content_denial_audited: std::sync::atomic::AtomicBool,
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
        let (fetched, tool_policy) = tokio::join!(
            managed_tools(admin.as_ref(), &auth, &persona_name),
            load_tool_policy(admin.as_ref(), &auth)
        );
        let tools_unavailable = fetched.failed || tool_policy.is_none();
        let managed_tools = if tool_policy.is_some() {
            fetched.tools
        } else {
            Vec::new()
        };
        let managed_policy = ManagedToolPolicy::from_tools(&managed_tools);
        let managed = managed_tools_to_definitions(managed_tools)
            .into_iter()
            .filter(|tool| {
                tool_policy
                    .as_ref()
                    .is_some_and(|policy| !policy.withholds(&managed_tool(&tool.function.name)))
            })
            .collect();
        let (mcp, declarative) = if tool_policy.is_some() {
            (mcp, declarative)
        } else {
            (None, None)
        };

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
            subagent: None,
            tool_policy,
            tools_unavailable,
            task_budget: crate::subagent_model::TaskCallBudget::new(),
            content_denial_audited: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub(crate) async fn count_session_policy_blocks(
        &self,
        session_id: uuid::Uuid,
        added: u32,
    ) -> Option<u32> {
        let counted = crate::policy_block::count_session_blocks_outcome(
            self.rate_limiter.redis(),
            self.auth.tenant(),
            session_id,
            added,
        )
        .await;
        match counted {
            Ok(total) => Some(total),
            Err(failure) => {
                if failure.report {
                    let event = crate::tool_approval::audit::block_count_unavailable_event(
                        &self.auth,
                        crate::tool_policy_gate::request_id(),
                        Some(session_id),
                    );
                    if let Err(error) = self.admin.post_tool_approval_audit(event).await {
                        warn!(
                            error = %error,
                            "an unavailable session block counter could not be audited"
                        );
                    }
                }
                None
            }
        }
    }

    pub(crate) async fn audit_repeated_block(
        &self,
        end: &crate::policy_block::TurnPolicyEnd,
        repeated: crate::tool_approval::audit::RepeatedBlocks,
    ) {
        warn!(
            refusal_class = %end.refusal_class,
            blocks = repeated.blocks,
            limit = repeated.limit,
            "the organisation policy blocked this session repeatedly and it is now on hold"
        );
        let Some(audit) = self.persona.audit.as_ref() else {
            return;
        };
        audit
            .record(crate::tool_approval::audit::AuditEntry {
                approval_id: uuid::Uuid::new_v4(),
                outcome: crate::tool_approval::audit::AuditedOutcome::RepeatedBlock,
                tool_name: end.tool_name.clone(),
                server_name: end.server_name.clone(),
                policy: Some(crate::tool_approval::audit::PolicyBlockDetail {
                    refusal_class: crate::tool_policy::contract_refusal_class(&end.refusal_class)
                        .to_string(),
                    repeated: Some(repeated),
                }),
            })
            .await;
    }

    #[must_use]
    pub fn tools_unavailable(&self) -> bool {
        self.tools_unavailable
    }

    #[must_use]
    pub(crate) fn policy_block_settings(&self) -> crate::admin::PolicyBlockSettings {
        self.tool_policy
            .as_ref()
            .map(CallerToolPolicy::settings)
            .unwrap_or_default()
    }

    fn mcp_tool<'a>(&self, registry: &McpRegistry, wire_name: &'a str) -> GatewayTool<'a> {
        GatewayTool {
            name: wire_name,
            kind: GatewayToolKind::Mcp,
            effect: registry.tool_effect(wire_name),
        }
    }

    fn withheld(&self, tool: &GatewayTool<'_>) -> bool {
        self.tool_policy
            .as_ref()
            .is_none_or(|policy| policy.withholds(tool))
    }

    async fn gate(
        &self,
        tool: &GatewayTool<'_>,
        server_name: &str,
        arguments: &str,
    ) -> anyhow::Result<GatedCall> {
        let Some(policy) = self.tool_policy.as_ref() else {
            return Err(anyhow::anyhow!("{}", not_offered_message(tool.name)));
        };
        gate_call(
            policy,
            tool,
            server_name,
            arguments,
            self.persona.audit.as_deref(),
        )
        .await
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
        approval_fingerprint(
            self.persona.rules.as_ref(),
            &self.managed_policy,
            self.tool_policy.as_ref(),
        )
    }

    pub fn enable_approvals(
        &mut self,
        approvals: Option<TurnApprovals>,
        audit: Arc<dyn ApprovalAuditSink>,
    ) {
        self.persona.approvals = approvals.map(Arc::new);
        self.persona.audit = Some(audit);
    }

    pub(crate) fn enable_subagent_model(
        &mut self,
        scope: crate::subagent_model::SubagentModelScope,
    ) {
        self.subagent = Some(scope);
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
            tools.extend(
                registry
                    .tool_definitions()
                    .into_iter()
                    .filter(|tool| !self.withheld(&self.mcp_tool(registry, &tool.function.name))),
            );
        }
        if let Some(registry) = &self.declarative {
            tools.extend(
                registry
                    .tool_definitions()
                    .into_iter()
                    .filter(|tool| !self.withheld(&plugin_tool(&tool.function.name))),
            );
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
            let gated = self
                .gate(&self.mcp_tool(registry, wire_name), &server_name, arguments)
                .await?;
            self.persona
                .authorise_with(
                    PersonaCall {
                        wire_name,
                        arguments,
                        server_name: &server_name,
                        session_offer: registry.offers_session_approval(wire_name),
                        decided_by: &gated.rule_key,
                    },
                    gated.gate,
                    channel,
                )
                .await?;
            self.guard_web_arguments(wire_name, &server_name, arguments)
                .await?;
            return self.call_mcp_tool(registry, wire_name, arguments).await;
        }

        if let Some(registry) = &self.declarative
            && let Some(plugin_name) = registry.plugin_name(wire_name)
        {
            let gated = self
                .gate(&plugin_tool(wire_name), plugin_name, arguments)
                .await?;
            self.persona
                .authorise_with(
                    PersonaCall {
                        wire_name,
                        arguments,
                        server_name: plugin_name,
                        session_offer: true,
                        decided_by: &gated.rule_key,
                    },
                    gated.gate,
                    channel,
                )
                .await?;
            self.guard_web_arguments(wire_name, plugin_name, arguments)
                .await?;
            let executor = crate::declarative::ReqwestExecutor::new();
            return registry.call_tool(wire_name, arguments, &executor).await;
        }

        if !self.offers_managed_tool(wire_name) {
            return Err(anyhow::anyhow!("{}", not_offered_message(wire_name)));
        }
        let prepared = self
            .prepared_web_call(wire_name, arguments)
            .map_err(anyhow::Error::new)?;
        let policy_arguments = prepared
            .as_ref()
            .map_or_else(|| arguments.to_string(), PreparedWebCall::policy_arguments);
        let gated = self
            .gate(
                &managed_tool(wire_name),
                MANAGED_TOOL_SERVER,
                &policy_arguments,
            )
            .await?;
        self.persona
            .authorise_with(
                PersonaCall::managed(wire_name, arguments).decided_by(&gated.rule_key),
                gated.gate,
                channel,
            )
            .await?;

        if let Some(prepared) = prepared {
            return self
                .call_web_tool(wire_name, prepared, &gated.rule_key)
                .await;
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

    async fn guard_web_arguments(
        &self,
        wire_name: &str,
        server_name: &str,
        arguments: &str,
    ) -> anyhow::Result<()> {
        let guarded = crate::web::tool_args::guard_tool_arguments(
            &self.admin,
            self.auth.tenant(),
            self.auth.user(),
            arguments,
        )
        .await;
        match guarded {
            Ok(()) => Ok(()),
            Err(error) => {
                Err(web_access_block(error, &self.web_access_call(wire_name, server_name)).await)
            }
        }
    }

    fn web_access_call<'a>(
        &'a self,
        tool_name: &'a str,
        server_name: &'a str,
    ) -> WebAccessCall<'a> {
        WebAccessCall {
            tool_name,
            server_name,
            audit: self.persona.audit.as_deref(),
        }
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

    fn prepared_web_call(
        &self,
        wire_name: &str,
        arguments: &str,
    ) -> Result<Option<PreparedWebCall>, WebError> {
        if !self.runs_managed_web_tool(wire_name) {
            return Ok(None);
        }
        PreparedWebCall::parse(wire_name, arguments).map(Some)
    }

    async fn call_web_tool(
        &self,
        wire_name: &str,
        prepared: PreparedWebCall,
        rule_key: &str,
    ) -> anyhow::Result<String> {
        let service = crate::web::service();
        let Some(policy) = self.tool_policy.as_ref() else {
            return Err(anyhow::anyhow!("{}", not_offered_message(WEB_FETCH_TOOL)));
        };
        let request = match prepared {
            PreparedWebCall::Search(request) => {
                let content = ContentFetchGuard::new(
                    policy,
                    MANAGED_TOOL_SERVER,
                    self.persona.audit.as_deref(),
                    &self.content_denial_audited,
                );
                return match service.search(&self.web_caller(), request, &content).await {
                    Ok(response) => Ok(response.text),
                    Err(error) => Err(web_access_block(
                        error,
                        &self.web_access_call(wire_name, MANAGED_TOOL_SERVER),
                    )
                    .await),
                };
            }
            PreparedWebCall::Fetch(request) => request,
        };
        let hops = PolicyHops::new(
            policy,
            rule_key.to_string(),
            MANAGED_TOOL_SERVER,
            self.persona.audit.as_deref(),
        );
        match service.fetch(&self.web_caller(), request, &hops).await {
            Ok(response) => Ok(render_fetch_for_model(&response)),
            Err(error) => match hops.refusal() {
                Some(refusal) => Err(anyhow::Error::new(refusal)),
                None => Err(web_access_block(
                    error,
                    &self.web_access_call(wire_name, MANAGED_TOOL_SERVER),
                )
                .await),
            },
        }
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
        let gated = self
            .gate(&managed_tool(TASK_TOOL), MANAGED_TOOL_SERVER, arguments)
            .await?;
        self.persona
            .authorise_with(
                PersonaCall::managed(TASK_TOOL, arguments).decided_by(&gated.rule_key),
                gated.gate,
                channel,
            )
            .await?;
        let _running = self
            .task_budget
            .admit()
            .map_err(gateway_tool_error_to_anyhow)?;
        self.rate_limiter
            .check_request(self.auth.tenant(), self.auth.user())
            .await
            .map_err(gateway_tool_error_to_anyhow)?;
        crate::subagent_model::run_task(
            crate::subagent_model::TaskCall {
                scope: self.subagent.as_ref(),
                admin: &self.admin,
                auth: &self.auth,
                persona_name: self.persona_name.as_str(),
                arguments,
            },
            delta_tx,
        )
        .await
        .map_err(gateway_tool_error_to_anyhow)
    }
}

fn approval_fingerprint(
    persona: Option<&PersonaToolRules>,
    policy: &ManagedToolPolicy,
    tool_policy: Option<&CallerToolPolicy>,
) -> String {
    let persona = persona.cloned().unwrap_or_default().fingerprint();
    let mut hasher = Sha256::new();
    hasher.update(persona.as_bytes());
    hasher.update([0x1f]);
    hasher.update(policy.fingerprint().as_bytes());
    hasher.update([0x1f]);
    hasher.update(
        tool_policy
            .map(CallerToolPolicy::fingerprint)
            .unwrap_or_default()
            .as_bytes(),
    );
    hex::encode(hasher.finalize())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PreparedWebCall {
    Search(SearchRequest),
    Fetch(FetchRequest),
}

impl PreparedWebCall {
    pub(crate) fn parse(wire_name: &str, arguments: &str) -> Result<Self, WebError> {
        let raw = if arguments.trim().is_empty() {
            "{}"
        } else {
            arguments
        };
        if wire_name == WEB_SEARCH_TOOL {
            return parse_search_request(raw.as_bytes()).map(Self::Search);
        }
        parse_fetch_request(raw.as_bytes()).map(Self::Fetch)
    }

    #[must_use]
    pub(crate) fn policy_arguments(&self) -> String {
        match self {
            Self::Search(request) => serde_json::json!({ "query": request.query }).to_string(),
            Self::Fetch(request) => serde_json::json!({ "url": request.url.as_str() }).to_string(),
        }
    }
}

fn managed_tool(name: &str) -> GatewayTool<'_> {
    GatewayTool {
        name,
        kind: GatewayToolKind::of_managed(name),
        effect: ToolEffect::Unknown,
    }
}

fn plugin_tool(name: &str) -> GatewayTool<'_> {
    GatewayTool {
        name,
        kind: GatewayToolKind::Plugin,
        effect: ToolEffect::Unknown,
    }
}

async fn load_tool_policy(admin: &dyn AdminClient, auth: &AuthContext) -> Option<CallerToolPolicy> {
    match admin.fetch_tool_policy(auth).await {
        Ok(policy) => Some(CallerToolPolicy::new(policy)),
        Err(error) => {
            warn!(
                error = %error,
                "the organisation's tool policy could not be loaded; this turn runs without gateway tools"
            );
            None
        }
    }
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
) -> FetchedManagedTools {
    if !crate::delegation_scope::managed_tools_allowed(auth.delegation()) {
        return FetchedManagedTools::default();
    }
    match admin.fetch_agent_tools(auth, persona_name).await {
        Ok(tools) => FetchedManagedTools {
            tools,
            failed: false,
        },
        Err(error) => {
            warn!(
                error = %error,
                "managed agent tools fetch failed; this turn runs without them and the person is told"
            );
            FetchedManagedTools {
                tools: Vec::new(),
                failed: true,
            }
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct FetchedManagedTools {
    pub(crate) tools: Vec<ManagedAgentTool>,
    pub(crate) failed: bool,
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

pub(crate) use persona::{MANAGED_TOOL_SERVER, PersonaApproval, PersonaCall};

#[cfg(test)]
#[path = "agent_tools_bot_tests.rs"]
mod bot_tests;

#[cfg(test)]
#[path = "agent_tools_offered_tests.rs"]
mod offered_tests;

#[cfg(test)]
#[path = "agent_tools_persona_tests.rs"]
mod persona_tests;
