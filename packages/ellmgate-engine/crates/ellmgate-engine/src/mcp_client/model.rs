use super::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Severity {
    Read,
    #[default]
    Unknown,
    Destructive,
    Forced,
}

impl From<ellmgate_gateway_api::mcp::McpToolSeverity> for Severity {
    fn from(value: ellmgate_gateway_api::mcp::McpToolSeverity) -> Self {
        use ellmgate_gateway_api::mcp::McpToolSeverity;
        match value {
            McpToolSeverity::Read => Severity::Read,
            McpToolSeverity::Unknown => Severity::Unknown,
            McpToolSeverity::Destructive => Severity::Destructive,
            McpToolSeverity::Forced => Severity::Forced,
        }
    }
}

impl Severity {
    fn as_api(self) -> ellmgate_engine_api::mcp::McpToolSeverity {
        use ellmgate_engine_api::mcp::McpToolSeverity;
        match self {
            Severity::Read => McpToolSeverity::Read,
            Severity::Unknown => McpToolSeverity::Unknown,
            Severity::Destructive => McpToolSeverity::Destructive,
            Severity::Forced => McpToolSeverity::Forced,
        }
    }

    pub fn ask_severity(self) -> crate::permission::AskSeverity {
        match self {
            Severity::Forced => crate::permission::AskSeverity {
                forced: true,
                destructive: false,
            },
            Severity::Destructive => crate::permission::AskSeverity {
                forced: false,
                destructive: true,
            },
            Severity::Read | Severity::Unknown => crate::permission::AskSeverity::default(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolEntry {
    pub server_name: String,
    pub policy_name: String,
    pub definition: Value,
    pub definition_hash: String,
    pub severity: Severity,
    pub gate_requirement: ellmgate_gateway_api::mcp::McpGateRequirementValue,
}

impl ToolEntry {
    pub fn requires_human_gate(&self) -> bool {
        self.gate_requirement == ellmgate_gateway_api::mcp::McpGateRequirementValue::HumanGate
    }

    pub fn ask_severity(&self) -> crate::permission::AskSeverity {
        let mut severity = self.severity.ask_severity();
        if self.requires_human_gate() {
            severity.forced = true;
        }
        severity
    }

    pub(super) fn attestation(&self) -> &'static str {
        if self.requires_human_gate() {
            GATE_ATTESTATION_APPROVED
        } else {
            GATE_ATTESTATION_NOT_REQUIRED
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerEntry {
    pub server_name: String,
    pub gate_requirement: ellmgate_gateway_api::mcp::McpGateRequirementValue,
    pub tool_count: u64,
    pub generation: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingServer {
    pub server_name: String,
    pub credential_mode: ellmgate_engine_api::mcp::McpCredentialMode,
    pub reason: ellmgate_engine_api::mcp::McpUnavailableReason,
}

#[derive(Clone, Debug)]
pub struct Inventory {
    pub(super) generation: String,
    pub(super) policy_version: String,
    pub(super) governance_mode: Option<ellmgate_engine_api::mcp::McpGovernanceMode>,
    pub(super) issued_at_ms: u64,
    pub(super) max_age_seconds: u64,
    pub(super) servers: BTreeMap<String, ServerEntry>,
    pub(super) tools: BTreeMap<String, ToolEntry>,
    pub(super) pending: Vec<PendingServer>,
    pub(super) etag: Option<String>,
    pub(super) loaded: bool,
    pub(super) refresh_problem: Option<ellmgate_engine_api::mcp::McpInventoryProblem>,
    pub(super) persona: Option<String>,
    pub(super) clock: Arc<dyn Clock>,
}

impl Inventory {
    pub fn empty(clock: Arc<dyn Clock>) -> Self {
        Self {
            generation: String::new(),
            policy_version: String::new(),
            governance_mode: None,
            issued_at_ms: 0,
            max_age_seconds: DEFAULT_MAX_AGE_SECONDS,
            servers: BTreeMap::new(),
            tools: BTreeMap::new(),
            pending: Vec::new(),
            etag: None,
            loaded: false,
            refresh_problem: None,
            persona: None,
            clock,
        }
    }

    pub fn persona(&self) -> Option<&str> {
        self.persona.as_deref()
    }

    pub fn keys(&self) -> Vec<String> {
        self.tools.keys().cloned().collect()
    }

    pub fn definitions(&self) -> Vec<Value> {
        self.tools
            .values()
            .map(|tool| tool.definition.clone())
            .collect()
    }

    pub fn tool(&self, wire_name: &str) -> Option<&ToolEntry> {
        self.tools.get(wire_name)
    }

    pub fn inventory_tools(&self) -> Vec<ellmgate_engine_api::mcp::McpInventoryTool> {
        self.tools
            .iter()
            .map(
                |(wire_name, tool)| ellmgate_engine_api::mcp::McpInventoryTool {
                    wire_name: wire_name.clone(),
                    server_name: tool.server_name.clone(),
                    severity: tool.severity.as_api(),
                    gate_requirement: tool.gate_requirement.as_str().to_string(),
                },
            )
            .collect()
    }

    pub fn pending_for(&self, server_name: &str) -> Option<&PendingServer> {
        self.pending
            .iter()
            .find(|entry| entry.server_name == server_name)
    }

    pub fn knows_server(&self, server_name: &str) -> bool {
        self.servers.contains_key(server_name) || self.pending_for(server_name).is_some()
    }

    pub(super) fn generation_for(&self, server_name: &str) -> String {
        self.servers
            .get(server_name)
            .map(|server| server.generation.clone())
            .unwrap_or_else(|| self.generation.clone())
    }

    pub fn age_ms(&self) -> u64 {
        self.clock.now_ms().saturating_sub(self.issued_at_ms)
    }

    pub fn freshness(&self) -> Result<(), DispatchFailure> {
        let age_ms = self.age_ms();
        let max_age_seconds = self.max_age_seconds;
        if !self.loaded || age_ms > max_age_seconds.saturating_mul(1000) {
            return Err(DispatchFailure::PolicyStale {
                age_ms,
                max_age_seconds,
            });
        }
        Ok(())
    }

    pub fn is_stale(&self) -> bool {
        self.loaded && self.freshness().is_err()
    }

    fn is_settled(&self) -> bool {
        self.pending.is_empty()
    }

    fn refresh_interval_ms(&self) -> u64 {
        if self.is_settled() {
            STATUS_REFRESH_INTERVAL_MS
        } else {
            UNSETTLED_REFRESH_INTERVAL_MS
        }
    }

    pub(super) fn needs_background_refresh(&self) -> bool {
        !self.loaded || self.age_ms() > self.refresh_interval_ms()
    }

    pub(super) fn status_map(&self) -> Map<String, Value> {
        let mut result = Map::new();
        for server in self.servers.values() {
            let status = if self.pending_for(&server.server_name).is_some() {
                "needs_auth"
            } else {
                "connected"
            };
            let mut entry = Map::new();
            entry.insert(String::from("status"), json!(status));
            entry.insert(String::from("toolCount"), json!(server.tool_count));
            entry.insert(
                String::from("gateRequirement"),
                json!(server.gate_requirement.as_str()),
            );
            result.insert(server.server_name.clone(), Value::Object(entry));
        }
        for pending in &self.pending {
            result
                .entry(pending.server_name.clone())
                .or_insert_with(|| json!({ "status": "needs_auth", "toolCount": 0 }));
        }
        result
    }
}
