use super::*;

#[derive(Clone, Debug)]
pub struct GovernedTool {
    pub wire_name: String,
    pub policy_name: String,
    pub server_name: String,
    pub severity: String,
    pub definition_hash: String,
    pub gate_requirement: String,
    pub description: Option<String>,
    pub parameters: Value,
}

impl GovernedTool {
    #[must_use]
    pub fn new(server_name: &str, wire_name: &str) -> Self {
        Self {
            wire_name: wire_name.to_string(),
            policy_name: format!("{server_name}__{wire_name}").to_lowercase(),
            server_name: server_name.to_string(),
            severity: String::from("read"),
            definition_hash: format!("hash-{wire_name}"),
            gate_requirement: String::from("none"),
            description: Some(format!("{wire_name} description")),
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    #[must_use]
    pub fn with_severity(mut self, severity: &str) -> Self {
        self.severity = severity.to_string();
        self
    }

    #[must_use]
    pub fn with_gate_requirement(mut self, requirement: &str) -> Self {
        self.gate_requirement = requirement.to_string();
        self
    }

    #[must_use]
    pub fn with_definition_hash(mut self, hash: &str) -> Self {
        self.definition_hash = hash.to_string();
        self
    }

    #[must_use]
    pub fn with_parameters(mut self, parameters: Value) -> Self {
        self.parameters = parameters;
        self
    }

    #[must_use]
    pub fn without_definition_hash(mut self) -> Self {
        self.definition_hash = String::new();
        self
    }

    pub(super) fn row(&self) -> Value {
        json!({
            "wireName": self.wire_name,
            "policyName": self.policy_name,
            "serverName": self.server_name,
            "severity": self.severity,
            "definitionHash": self.definition_hash,
            "gateRequirement": self.gate_requirement,
            "function": {
                "name": self.wire_name,
                "description": self.description,
                "parameters": self.parameters,
            },
        })
    }
}

#[derive(Clone, Debug)]
pub struct GovernedServer {
    pub server_name: String,
    pub gate_requirement: String,
    pub tool_count: u64,
    pub generation: String,
}

impl GovernedServer {
    #[must_use]
    pub fn new(server_name: &str) -> Self {
        Self {
            server_name: server_name.to_string(),
            gate_requirement: String::from("none"),
            tool_count: 0,
            generation: format!("gen-{server_name}"),
        }
    }

    #[must_use]
    pub fn with_gate_requirement(mut self, requirement: &str) -> Self {
        self.gate_requirement = requirement.to_string();
        self
    }

    #[must_use]
    pub fn with_generation(mut self, generation: &str) -> Self {
        self.generation = generation.to_string();
        self
    }

    pub(super) fn row(&self) -> Value {
        json!({
            "serverName": self.server_name,
            "gateRequirement": self.gate_requirement,
            "toolCount": self.tool_count,
            "generation": self.generation,
        })
    }
}

#[derive(Clone, Debug)]
pub struct PendingAuthorization {
    pub server_name: String,
    pub credential_mode: String,
    pub reason: String,
}

impl PendingAuthorization {
    #[must_use]
    pub fn new(server_name: &str) -> Self {
        Self {
            server_name: server_name.to_string(),
            credential_mode: String::from("per_user_oauth"),
            reason: String::from("user_authorization_required"),
        }
    }

    pub(super) fn row(&self) -> Value {
        json!({
            "serverName": self.server_name,
            "credentialMode": self.credential_mode,
            "reason": self.reason,
        })
    }
}

#[derive(Clone, Debug)]
pub struct GovernedInventory {
    pub generation: String,
    pub policy_version: String,
    pub governance_mode: String,
    pub servers: Vec<GovernedServer>,
    pub tools: Vec<GovernedTool>,
    pub pending: Vec<PendingAuthorization>,
}

impl Default for GovernedInventory {
    fn default() -> Self {
        Self {
            generation: String::from("gen-fixture"),
            policy_version: String::from("mcp-grant-v1"),
            governance_mode: String::from("enforce"),
            servers: Vec::new(),
            tools: Vec::new(),
            pending: Vec::new(),
        }
    }
}

impl GovernedInventory {
    #[must_use]
    pub fn offering(server_name: &str, wire_names: &[&str]) -> Self {
        let tools: Vec<GovernedTool> = wire_names
            .iter()
            .map(|wire_name| GovernedTool::new(server_name, wire_name))
            .collect();
        Self::default().with_server_offering(server_name, tools)
    }

    #[must_use]
    pub fn with_server_offering(mut self, server_name: &str, tools: Vec<GovernedTool>) -> Self {
        let mut server = GovernedServer::new(server_name);
        server.tool_count = tools.len() as u64;
        self.servers.push(server);
        self.tools.extend(tools);
        self
    }

    #[must_use]
    pub fn with_pending(mut self, pending: PendingAuthorization) -> Self {
        self.pending.push(pending);
        self
    }

    #[must_use]
    pub fn with_generation(mut self, generation: &str) -> Self {
        self.generation = generation.to_string();
        self
    }

    pub fn redefine(
        &mut self,
        wire_name: &str,
        redefine: impl FnOnce(GovernedTool) -> GovernedTool,
    ) {
        let Some(tool) = self
            .tools
            .iter_mut()
            .find(|tool| tool.wire_name == wire_name)
        else {
            panic!("{wire_name} is not in this inventory, so redefining it proves nothing");
        };
        *tool = redefine(tool.clone());
    }

    #[must_use]
    pub fn to_json(&self) -> Value {
        json!({
            "generation": self.generation,
            "policyVersion": self.policy_version,
            "governanceMode": self.governance_mode,
            "servers": self.servers.iter().map(GovernedServer::row).collect::<Vec<Value>>(),
            "tools": self.tools.iter().map(GovernedTool::row).collect::<Vec<Value>>(),
            "serversPendingAuthorization": self
                .pending
                .iter()
                .map(PendingAuthorization::row)
                .collect::<Vec<Value>>(),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum GatewayRefusal {
    AuthorizationRequired,
    ToolDenied,
    DefinitionDrift,
    GateRequired,
    ServerUnavailable,
    RateLimited,
    BadRequest,
    PolicyResolverUnreachable,
}

impl GatewayRefusal {
    pub const ALL: &'static [Self] = &[
        Self::AuthorizationRequired,
        Self::ToolDenied,
        Self::DefinitionDrift,
        Self::GateRequired,
        Self::ServerUnavailable,
        Self::RateLimited,
        Self::BadRequest,
        Self::PolicyResolverUnreachable,
    ];

    #[must_use]
    pub const fn status(self) -> StatusCode {
        match self {
            Self::AuthorizationRequired
            | Self::ToolDenied
            | Self::DefinitionDrift
            | Self::GateRequired => StatusCode::FORBIDDEN,
            Self::ServerUnavailable => StatusCode::BAD_GATEWAY,
            Self::PolicyResolverUnreachable => StatusCode::SERVICE_UNAVAILABLE,
            Self::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            Self::BadRequest => StatusCode::BAD_REQUEST,
        }
    }

    #[must_use]
    pub const fn error_code(self) -> Option<&'static str> {
        match self {
            Self::AuthorizationRequired => Some("mcp_authorization_required"),
            Self::ToolDenied => Some("mcp_tool_denied"),
            Self::DefinitionDrift => Some("mcp_definition_drift"),
            Self::GateRequired => Some("mcp_gate_required"),
            Self::ServerUnavailable => Some("mcp_server_unavailable"),
            Self::RateLimited | Self::BadRequest | Self::PolicyResolverUnreachable => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum AuthorizationRefusal {
    NotFound,
    BadRequest,
    ProviderUnavailable,
    TransactionStoreUnavailable,
    RateLimited,
    Unauthenticated,
    AuthorizationRequired,
    Forbidden,
}

impl AuthorizationRefusal {
    pub const ALL: &'static [Self] = &[
        Self::NotFound,
        Self::BadRequest,
        Self::ProviderUnavailable,
        Self::TransactionStoreUnavailable,
        Self::RateLimited,
        Self::Unauthenticated,
        Self::AuthorizationRequired,
        Self::Forbidden,
    ];

    #[must_use]
    pub const fn status(self) -> StatusCode {
        match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::BadRequest => StatusCode::BAD_REQUEST,
            Self::ProviderUnavailable => StatusCode::BAD_GATEWAY,
            Self::TransactionStoreUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            Self::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            Self::Unauthenticated => StatusCode::UNAUTHORIZED,
            Self::AuthorizationRequired | Self::Forbidden => StatusCode::FORBIDDEN,
        }
    }

    #[must_use]
    pub const fn error_code(self) -> Option<&'static str> {
        match self {
            Self::ProviderUnavailable => Some("mcp_server_unavailable"),
            Self::TransactionStoreUnavailable => Some("service_unavailable"),
            Self::NotFound | Self::BadRequest | Self::RateLimited | Self::Unauthenticated => None,
            Self::AuthorizationRequired => Some("mcp_authorization_required"),
            Self::Forbidden => Some("mcp_tool_denied"),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub enum InventoryBehaviour {
    #[default]
    Serve,
    Unmodified,
    Refuse(GatewayRefusal),
    Slow(Duration),
    Malformed(String),
}

#[derive(Clone, Debug)]
pub enum CallBehaviour {
    Answer {
        result: String,
        is_error: bool,
        generation_stale: bool,
    },
    Refuse(GatewayRefusal),
    Slow {
        delay: Duration,
        result: String,
    },
    Malformed(String),
}

impl Default for CallBehaviour {
    fn default() -> Self {
        Self::Answer {
            result: String::from("ok"),
            is_error: false,
            generation_stale: false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum AuthorizationBehaviour {
    Launch {
        launch_url: String,
        expires_in_ms: i64,
    },
    Refuse(AuthorizationRefusal),
    Slow(Duration),
    Body(String),
}

impl Default for AuthorizationBehaviour {
    fn default() -> Self {
        Self::Launch {
            launch_url: String::from("https://idp.example.test/mcp/oauth/launch"),
            expires_in_ms: 600_000,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub enum RevocationBehaviour {
    #[default]
    Revoked,
    RevokedCount(u64),
    Refuse(StatusCode),
    Body(String),
    Slow(Duration),
}
