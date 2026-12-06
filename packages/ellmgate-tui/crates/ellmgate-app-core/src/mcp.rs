use std::collections::{BTreeMap, BTreeSet};

use ellmgate_engine_api::mcp::{
    McpInventoryProblem, McpPendingAuthorization, McpServerProblemCode, McpServerState,
    McpUnavailableReason,
};

pub mod authorisation;
mod instant;
pub mod panel;
pub mod revocation;

pub use instant::now_ms;
pub use panel::{McpPanel, McpRow};

const WIRE_SEPARATOR: &str = "__";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpTone {
    Ok,
    Warn,
    Error,
    Muted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpState {
    Ready,
    NeedsAuth,
    Unavailable,
    Withheld,
    Stale,
    Unreachable,
}

impl McpState {
    pub fn label(self) -> &'static str {
        match self {
            McpState::Ready => "ready",
            McpState::NeedsAuth => "needs authorisation",
            McpState::Unavailable => "unavailable",
            McpState::Withheld => "withheld",
            McpState::Stale => "policy stale",
            McpState::Unreachable => "status unknown",
        }
    }

    pub fn glyph(self) -> &'static str {
        match self {
            McpState::Ready => "\u{25cf}",
            McpState::NeedsAuth => "\u{26a0}",
            McpState::Unavailable => "\u{2716}",
            McpState::Withheld => "\u{25cb}",
            McpState::Stale => "\u{25b2}",
            McpState::Unreachable => "\u{2298}",
        }
    }

    pub fn tone(self) -> McpTone {
        match self {
            McpState::Ready => McpTone::Ok,
            McpState::NeedsAuth => McpTone::Warn,
            McpState::Unavailable | McpState::Stale | McpState::Unreachable => McpTone::Error,
            McpState::Withheld => McpTone::Muted,
        }
    }

    pub fn action_hint(self) -> &'static str {
        match self {
            McpState::Ready => "your administrator offers it to the model",
            McpState::NeedsAuth => "enter or a opens this service's sign-in page in your browser",
            McpState::Unavailable => {
                "this server cannot be used \u{b7} its row says why \u{b7} r asks the engine again"
            }
            McpState::Withheld => "your administrator withholds it from the model",
            McpState::Stale => "r refetches the policy",
            McpState::Unreachable => "r asks the engine again",
        }
    }

    pub fn is_offered(self) -> bool {
        matches!(self, McpState::Ready)
    }

    pub fn is_settled(self) -> bool {
        matches!(self, McpState::Ready | McpState::Withheld)
    }

    pub fn awaits_the_gateway(self) -> bool {
        matches!(
            self,
            McpState::Unavailable | McpState::Stale | McpState::Unreachable
        )
    }

    pub fn is_authorisable(self) -> bool {
        matches!(self, McpState::NeedsAuth)
    }

    pub fn is_revocable(self) -> bool {
        matches!(
            self,
            McpState::Ready | McpState::Withheld | McpState::Unavailable
        )
    }

    pub fn from_plane(plane: McpPlane) -> Self {
        match plane {
            McpPlane::Fresh => McpState::Ready,
            McpPlane::Stale { .. } => McpState::Stale,
            McpPlane::Problem(McpInventoryProblem::GatewayUnavailable)
            | McpPlane::Pending
            | McpPlane::Unreachable => McpState::Unreachable,
            McpPlane::Problem(_) => McpState::Unavailable,
        }
    }

    fn of_server(state: &McpServerState) -> Self {
        match state {
            McpServerState::Connected(_) => McpState::Ready,
            McpServerState::NeedsAuthorization(_) => McpState::NeedsAuth,
            McpServerState::Disabled(_) => McpState::Withheld,
            McpServerState::Failed(_)
            | McpServerState::NeedsClientRegistration(_)
            | McpServerState::CredentialError(_) => McpState::Unavailable,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpSeverity {
    Read,
    Unknown,
    Destructive,
    Forced,
}

impl McpSeverity {
    pub fn label(self) -> &'static str {
        match self {
            McpSeverity::Read => "read",
            McpSeverity::Unknown => "unknown",
            McpSeverity::Destructive => "destructive",
            McpSeverity::Forced => "forced",
        }
    }

    pub fn tone(self) -> McpTone {
        match self {
            McpSeverity::Read => McpTone::Muted,
            McpSeverity::Unknown | McpSeverity::Forced => McpTone::Warn,
            McpSeverity::Destructive => McpTone::Error,
        }
    }

    fn from_api(severity: ellmgate_engine_api::mcp::McpToolSeverity) -> Self {
        use ellmgate_engine_api::mcp::McpToolSeverity;
        match severity {
            McpToolSeverity::Read => McpSeverity::Read,
            McpToolSeverity::Unknown => McpSeverity::Unknown,
            McpToolSeverity::Destructive => McpSeverity::Destructive,
            McpToolSeverity::Forced => McpSeverity::Forced,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpGate {
    NotRequired,
    Human,
}

impl McpGate {
    fn from_wire(raw: &str) -> Self {
        match raw.trim() {
            "" | "none" => McpGate::NotRequired,
            _ => McpGate::Human,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            McpGate::NotRequired => "",
            McpGate::Human => "human gate",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpPlane {
    Fresh,
    Pending,
    Stale { age_ms: u64, max_age_seconds: u64 },
    Problem(McpInventoryProblem),
    Unreachable,
}

impl McpPlane {
    pub fn label(self) -> &'static str {
        match self {
            McpPlane::Fresh => "policy loaded",
            McpPlane::Pending => "policy not loaded yet",
            McpPlane::Stale { .. } => McpState::Stale.label(),
            McpPlane::Problem(problem) => problem_label(problem),
            McpPlane::Unreachable => McpState::Unreachable.label(),
        }
    }
}

fn problem_label(problem: McpInventoryProblem) -> &'static str {
    match problem {
        McpInventoryProblem::SignInRequired => "sign-in required",
        McpInventoryProblem::AccessRefused | McpInventoryProblem::PersonaUnavailable => {
            "access refused"
        }
        McpInventoryProblem::GatewayUnavailable => "gateway unavailable",
    }
}

fn problem_banner(problem: McpInventoryProblem) -> &'static str {
    match problem {
        McpInventoryProblem::SignInRequired => {
            "mcp access refused \u{b7} sign in again \u{b7} local tools unaffected"
        }
        McpInventoryProblem::AccessRefused => {
            "mcp access refused \u{b7} ask your administrator \u{b7} local tools unaffected"
        }
        McpInventoryProblem::PersonaUnavailable => {
            "mcp access refused \u{b7} no agent persona is available to you \u{b7} ask your administrator \u{b7} local tools unaffected"
        }
        McpInventoryProblem::GatewayUnavailable => {
            "mcp status unknown \u{b7} the gateway could not be reached \u{b7} r tries again \u{b7} local tools unaffected"
        }
    }
}

fn plane_of(value: &ellmgate_engine_api::mcp::McpInventory) -> McpPlane {
    let problem = value
        .refresh_problem
        .filter(|_| !value.loaded || value.stale);
    match problem {
        Some(problem) => McpPlane::Problem(problem),
        None if value.stale => McpPlane::Stale {
            age_ms: value.age_ms.unwrap_or(0),
            max_age_seconds: value.max_age_seconds.unwrap_or(0),
        },
        None if !value.loaded => McpPlane::Pending,
        None => McpPlane::Fresh,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpBanner {
    pub text: String,
    pub tone: McpTone,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpStation {
    pub text: String,
    pub tone: McpTone,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpServer {
    pub name: String,
    pub status: McpState,
    pub tool_count: u64,
    pub gate: McpGate,
    pub detail: Option<String>,
}

impl McpServer {
    fn from_state(name: String, state: &McpServerState) -> Self {
        let status = McpState::of_server(state);
        let (tool_count, gate, detail) = match state {
            McpServerState::Connected(summary)
            | McpServerState::Disabled(summary)
            | McpServerState::NeedsAuthorization(summary) => {
                (summary.tool_count, summary.gate_requirement.clone(), None)
            }
            McpServerState::Failed(problem)
            | McpServerState::NeedsClientRegistration(problem)
            | McpServerState::CredentialError(problem) => {
                let detail = match problem.code {
                    McpServerProblemCode::McpServerUnavailable => String::from(
                        "the engine could not use this server \u{b7} r asks the engine again",
                    ),
                };
                (
                    problem.tool_count,
                    problem.gate_requirement.clone(),
                    Some(detail),
                )
            }
        };
        Self {
            name,
            status,
            tool_count: tool_count.unwrap_or(0),
            gate: McpGate::from_wire(gate.as_deref().unwrap_or_default()),
            detail,
        }
    }

    pub fn measure(&self) -> String {
        let tools = match self.tool_count {
            0 => String::from("no tools"),
            1 => String::from("1 tool"),
            count => format!("{count} tools"),
        };
        match self.gate {
            McpGate::NotRequired => tools,
            McpGate::Human => format!("{tools} \u{b7} {}", McpGate::Human.label()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpTool {
    pub wire_name: String,
    pub server_name: Option<String>,
    pub severity: McpSeverity,
    pub gate: McpGate,
}

impl McpTool {
    pub fn short_name(&self) -> &str {
        match &self.server_name {
            Some(server) => self
                .wire_name
                .strip_prefix(&format!("{server}{WIRE_SEPARATOR}"))
                .unwrap_or(&self.wire_name),
            None => &self.wire_name,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpInventory {
    pub plane: McpPlane,
    pub servers: Vec<McpServer>,
    pub tools: Vec<McpTool>,
    pub generation: String,
    pub policy_version: String,
    pub governance_mode: String,
    pub loaded: bool,
}

impl McpInventory {
    pub fn unreachable() -> Self {
        Self {
            plane: McpPlane::Unreachable,
            servers: Vec::new(),
            tools: Vec::new(),
            generation: String::new(),
            policy_version: String::new(),
            governance_mode: String::new(),
            loaded: false,
        }
    }

    pub fn from_engine(value: &ellmgate_engine_api::mcp::McpInventory) -> Self {
        let mut parsed: BTreeMap<String, McpServer> = BTreeMap::new();
        for state in &value.servers {
            let name = state.server_name().trim().to_string();
            if name.is_empty() {
                continue;
            }
            let server = McpServer::from_state(name.clone(), state);
            parsed.insert(name, server);
        }
        for pending in &value.servers_pending_authorization {
            let name = pending.server_name.trim().to_string();
            if name.is_empty() {
                continue;
            }
            let status = if awaits_sign_in(pending.reason) {
                McpState::NeedsAuth
            } else {
                McpState::Unavailable
            };
            let detail = if status == McpState::NeedsAuth {
                pending_detail(pending)
            } else {
                Some(String::from(unavailable_detail(pending.reason)))
            };
            let server = parsed.entry(name.clone()).or_insert_with(|| McpServer {
                name: name.clone(),
                status,
                tool_count: 0,
                gate: McpGate::NotRequired,
                detail: None,
            });
            server.status = status;
            server.detail = detail;
        }
        let names: BTreeSet<String> = parsed.keys().cloned().collect();
        let tools = parse_tools(&value.tools, &names);
        Self {
            plane: plane_of(value),
            servers: parsed.into_values().collect(),
            tools,
            generation: if value.loaded || value.generation > 0 {
                value.generation.to_string()
            } else {
                String::new()
            },
            policy_version: value.policy_version.clone().unwrap_or_default(),
            governance_mode: value
                .governance_mode
                .map(|mode| mode.as_str().to_string())
                .unwrap_or_default(),
            loaded: value.loaded,
        }
    }

    pub fn server(&self, name: &str) -> Option<&McpServer> {
        self.servers.iter().find(|server| server.name == name)
    }

    pub fn effective_state(&self, server: &McpServer) -> McpState {
        match self.plane {
            McpPlane::Unreachable | McpPlane::Pending => McpState::Unreachable,
            McpPlane::Stale { .. } | McpPlane::Problem(_)
                if server.status == McpState::Withheld =>
            {
                McpState::Withheld
            }
            McpPlane::Stale { .. } | McpPlane::Problem(_) => McpState::Stale,
            McpPlane::Fresh => server.status,
        }
    }

    pub fn state_of(&self, name: &str) -> Option<McpState> {
        self.server(name).map(|server| self.effective_state(server))
    }

    pub fn awaits_the_gateway(&self) -> bool {
        !matches!(self.plane, McpPlane::Fresh)
            || self
                .servers
                .iter()
                .any(|server| self.effective_state(server).awaits_the_gateway())
    }

    pub fn tools_for(&self, server_name: &str) -> Vec<&McpTool> {
        self.tools
            .iter()
            .filter(|tool| tool.server_name.as_deref() == Some(server_name))
            .collect()
    }

    pub fn unattributed_tools(&self) -> Vec<&McpTool> {
        self.tools
            .iter()
            .filter(|tool| tool.server_name.is_none())
            .collect()
    }

    pub fn banner(&self) -> Option<McpBanner> {
        match self.plane {
            McpPlane::Fresh => None,
            McpPlane::Pending => Some(McpBanner {
                text: String::from(
                    "mcp policy not loaded yet \u{b7} r asks the engine again \u{b7} local tools unaffected",
                ),
                tone: McpTone::Warn,
            }),
            McpPlane::Problem(problem) => Some(McpBanner {
                text: String::from(problem_banner(problem)),
                tone: McpTone::Error,
            }),
            McpPlane::Unreachable => Some(McpBanner {
                text: String::from(
                    "mcp status unknown \u{b7} the engine has not answered \u{b7} local tools unaffected",
                ),
                tone: McpTone::Error,
            }),
            McpPlane::Stale {
                age_ms,
                max_age_seconds,
            } => {
                let age = if self.generation.is_empty() {
                    String::from("never loaded")
                } else {
                    format!(
                        "{} old, ceiling {}",
                        format_duration_ms(age_ms),
                        format_duration_ms(max_age_seconds.saturating_mul(1000))
                    )
                };
                Some(McpBanner {
                    text: format!(
                        "mcp policy stale \u{b7} {age} \u{b7} calls refused \u{b7} local tools unaffected"
                    ),
                    tone: McpTone::Error,
                })
            }
        }
    }

    pub fn counts(&self) -> BTreeMap<&'static str, usize> {
        let mut counts: BTreeMap<&'static str, usize> = BTreeMap::new();
        for server in &self.servers {
            *counts
                .entry(self.effective_state(server).label())
                .or_insert(0) += 1;
        }
        counts
    }

    pub fn summary(&self) -> String {
        if self.servers.is_empty() {
            return match self.plane {
                McpPlane::Unreachable | McpPlane::Pending | McpPlane::Problem(_) => {
                    String::from(self.plane.label())
                }
                McpPlane::Fresh | McpPlane::Stale { .. } => String::from("no servers"),
            };
        }
        self.counts()
            .into_iter()
            .map(|(label, count)| format!("{count} {label}"))
            .collect::<Vec<String>>()
            .join(" \u{b7} ")
    }

    pub fn station(&self) -> Option<McpStation> {
        match self.plane {
            McpPlane::Unreachable => Some(McpStation {
                text: String::from("\u{2716} MCP OFFLINE"),
                tone: McpTone::Error,
            }),
            McpPlane::Pending => None,
            McpPlane::Problem(McpInventoryProblem::GatewayUnavailable) => Some(McpStation {
                text: String::from("\u{2716} MCP OFFLINE"),
                tone: McpTone::Error,
            }),
            McpPlane::Problem(_) => Some(McpStation {
                text: String::from("\u{2716} MCP REFUSED"),
                tone: McpTone::Error,
            }),
            McpPlane::Stale { .. } if self.loaded && self.servers.is_empty() => None,
            McpPlane::Stale { .. } => Some(McpStation {
                text: String::from("\u{25b2} MCP STALE"),
                tone: McpTone::Error,
            }),
            McpPlane::Fresh => {
                let unavailable = self.count_of(McpState::Unavailable);
                if unavailable > 0 {
                    return Some(McpStation {
                        text: format!("\u{2716} MCP {unavailable} DOWN"),
                        tone: McpTone::Error,
                    });
                }
                let pending = self.count_of(McpState::NeedsAuth);
                if pending > 0 {
                    return Some(McpStation {
                        text: format!("\u{26a0} MCP AUTH {pending}"),
                        tone: McpTone::Warn,
                    });
                }
                None
            }
        }
    }

    fn count_of(&self, state: McpState) -> usize {
        self.servers
            .iter()
            .filter(|server| self.effective_state(server) == state)
            .count()
    }
}

fn awaits_sign_in(reason: McpUnavailableReason) -> bool {
    reason == McpUnavailableReason::UserAuthorizationRequired
}

fn unavailable_detail(reason: McpUnavailableReason) -> &'static str {
    match reason {
        McpUnavailableReason::UserAuthorizationRequired => {
            "this server is waiting for you to sign in \u{b7} a starts the sign-in"
        }
        McpUnavailableReason::CredentialUnavailable => {
            "your stored sign-in could not be used \u{b7} x deletes it so you can sign in again"
        }
        McpUnavailableReason::ServerMisconfigured => {
            "this server's settings are not usable \u{b7} check it under MCP servers in the admin console"
        }
        McpUnavailableReason::ServerUnreachable => {
            "the gateway could not reach this server \u{b7} r asks the engine again"
        }
        McpUnavailableReason::ExcludedByGovernance => {
            "policy is offering none of its tools \u{b7} check its tools and grants in the admin console"
        }
    }
}

fn pending_detail(pending: &McpPendingAuthorization) -> Option<String> {
    let parts: Vec<String> = [pending.credential_mode.as_str(), pending.reason.as_str()]
        .into_iter()
        .map(|part| part.trim().to_string())
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" \u{b7} "))
    }
}

fn parse_tools(
    tools: &[ellmgate_engine_api::mcp::McpInventoryTool],
    servers: &BTreeSet<String>,
) -> Vec<McpTool> {
    tools
        .iter()
        .filter_map(|entry| {
            let wire_name = entry.wire_name.trim().to_string();
            if wire_name.is_empty() {
                return None;
            }
            let reported = entry.server_name.trim();
            let server_name = if reported.is_empty() {
                attribute(&wire_name, servers)
            } else {
                Some(reported.to_string())
            };
            Some(McpTool {
                wire_name,
                server_name,
                severity: McpSeverity::from_api(entry.severity),
                gate: McpGate::from_wire(&entry.gate_requirement),
            })
        })
        .collect()
}

fn attribute(wire_name: &str, servers: &BTreeSet<String>) -> Option<String> {
    servers
        .iter()
        .filter(|server| wire_name.starts_with(&format!("{server}{WIRE_SEPARATOR}")))
        .max_by_key(|server| server.len())
        .cloned()
}

fn format_duration_ms(millis: u64) -> String {
    let seconds = millis / 1000;
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let minutes = seconds / 60;
    if minutes < 60 {
        return format!("{minutes}m");
    }
    format!("{}h", minutes / 60)
}

#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;
