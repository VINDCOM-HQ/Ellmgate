use std::collections::{BTreeSet, HashMap};
use std::fmt;

use serde::Deserialize;
use serde_json::{Map, Number, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const MCP_WIRE_NAME_SEPARATOR: &str = "__";
pub const MCP_POLICY_NAME_MAX_LEN: usize = 200;
pub const MAX_MCP_INGEST_DEPTH: usize = 128;

pub const MCP_GATE_REQUIREMENT_NONE: &str = "none";
pub const MCP_GATE_REQUIREMENT_HUMAN_GATE: &str = "human_gate";
pub const MCP_GATE_ATTESTATION_APPROVED: &str = "approved";
pub const MCP_GATE_ATTESTATION_NOT_REQUIRED: &str = "not_required";
pub const MCP_GATE_ATTESTATION_ABSENT: &str = "absent";

const GENERATION_FIELD_SEPARATOR: char = '\u{1f}';

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolvedMcpServer {
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: String,
    pub url: Option<String>,
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default, rename = "mcpServerId")]
    pub mcp_server_id: Option<String>,
    #[serde(default, rename = "credentialMode")]
    pub credential_mode: Option<String>,
    #[serde(default)]
    pub command: Vec<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default = "default_mcp_timeout_ms", rename = "connectTimeoutMs")]
    pub connect_timeout_ms: u64,
    #[serde(default = "default_mcp_timeout_ms", rename = "toolCallTimeoutMs")]
    pub tool_call_timeout_ms: u64,
    #[serde(default, rename = "annotationTrust")]
    pub annotation_trust: McpAnnotationTrust,
    #[serde(default, rename = "capturePayloads")]
    pub capture_payloads: bool,
}

pub const MCP_DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const MCP_MIN_TIMEOUT_MS: u64 = 1_000;
pub const MCP_MAX_TIMEOUT_MS: u64 = 300_000;

const fn default_mcp_timeout_ms() -> u64 {
    MCP_DEFAULT_TIMEOUT_MS
}

#[must_use]
pub fn bounded_mcp_timeout(millis: u64) -> std::time::Duration {
    std::time::Duration::from_millis(millis.clamp(MCP_MIN_TIMEOUT_MS, MCP_MAX_TIMEOUT_MS))
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpAnnotationTrust {
    Trusted,
    #[default]
    #[serde(other)]
    Untrusted,
}

impl Default for ResolvedMcpServer {
    fn default() -> Self {
        Self {
            name: String::new(),
            server_type: "remote".to_string(),
            url: None,
            slug: None,
            mcp_server_id: None,
            credential_mode: None,
            command: Vec::new(),
            args: Vec::new(),
            env: HashMap::new(),
            headers: HashMap::new(),
            connect_timeout_ms: MCP_DEFAULT_TIMEOUT_MS,
            tool_call_timeout_ms: MCP_DEFAULT_TIMEOUT_MS,
            annotation_trust: McpAnnotationTrust::Untrusted,
            capture_payloads: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpCredentialMode {
    None,
    TenantShared,
    PerUserOauth,
    Ema,
    IdentityForward,
    Unrecognised,
}

impl McpCredentialMode {
    #[must_use]
    pub fn from_wire(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            None | Some("") | Some("none") => Self::None,
            Some("tenant_shared") => Self::TenantShared,
            Some("per_user_oauth") => Self::PerUserOauth,
            Some("ema") => Self::Ema,
            Some("identity_forward") => Self::IdentityForward,
            Some(_) => Self::Unrecognised,
        }
    }

    #[must_use]
    pub const fn is_per_principal(self) -> bool {
        matches!(
            self,
            Self::PerUserOauth | Self::Ema | Self::IdentityForward | Self::Unrecognised
        )
    }
}

impl ResolvedMcpServer {
    #[must_use]
    pub fn credential_mode_kind(&self) -> McpCredentialMode {
        McpCredentialMode::from_wire(self.credential_mode.as_deref())
    }

    #[must_use]
    pub fn connect_timeout(&self) -> std::time::Duration {
        bounded_mcp_timeout(self.connect_timeout_ms)
    }

    #[must_use]
    pub fn tool_call_timeout(&self) -> std::time::Duration {
        bounded_mcp_timeout(self.tool_call_timeout_ms)
    }

    #[must_use]
    pub fn policy_slug(&self) -> Option<String> {
        self.slug
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_ascii_lowercase)
    }
}

#[must_use]
pub fn mcp_policy_wire_name(slug: &str, tool_name: &str) -> String {
    format!("{slug}{MCP_WIRE_NAME_SEPARATOR}{tool_name}").to_ascii_lowercase()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpGateRequirement {
    None,
    HumanGate,
    Unrecognised,
}

impl McpGateRequirement {
    #[must_use]
    pub fn from_wire(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            None | Some("") | Some(MCP_GATE_REQUIREMENT_NONE) => Self::None,
            Some(MCP_GATE_REQUIREMENT_HUMAN_GATE) => Self::HumanGate,
            Some(_) => Self::Unrecognised,
        }
    }

    #[must_use]
    pub const fn requires_human_gate(self) -> bool {
        matches!(self, Self::HumanGate | Self::Unrecognised)
    }

    #[must_use]
    pub const fn enforced_wire_value(self) -> &'static str {
        if self.requires_human_gate() {
            MCP_GATE_REQUIREMENT_HUMAN_GATE
        } else {
            MCP_GATE_REQUIREMENT_NONE
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpGatePolicy {
    default_requirement: McpGateRequirement,
    named_servers: BTreeSet<String>,
}

impl McpGatePolicy {
    #[must_use]
    pub fn new(default_raw: Option<&str>, named_raw: Option<&str>) -> Self {
        let named_servers = named_raw
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(str::to_ascii_lowercase)
            .collect();
        Self {
            default_requirement: McpGateRequirement::from_wire(default_raw),
            named_servers,
        }
    }

    #[must_use]
    pub fn requirement_for(&self, server_name: &str) -> McpGateRequirement {
        if self.default_requirement.requires_human_gate() {
            return self.default_requirement;
        }
        if self
            .named_servers
            .contains(&server_name.trim().to_ascii_lowercase())
        {
            return McpGateRequirement::HumanGate;
        }
        McpGateRequirement::None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpGateAttestation {
    Approved,
    NotRequired,
    Absent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("mcp gate attestation is not a recognised value")]
pub struct McpGateAttestationError;

impl McpGateAttestation {
    pub fn from_wire(raw: Option<&str>) -> Result<Self, McpGateAttestationError> {
        match raw {
            None => Ok(Self::Absent),
            Some(MCP_GATE_ATTESTATION_APPROVED) => Ok(Self::Approved),
            Some(MCP_GATE_ATTESTATION_NOT_REQUIRED) => Ok(Self::NotRequired),
            Some(_) => Err(McpGateAttestationError),
        }
    }

    #[must_use]
    pub const fn wire_value(self) -> &'static str {
        match self {
            Self::Approved => MCP_GATE_ATTESTATION_APPROVED,
            Self::NotRequired => MCP_GATE_ATTESTATION_NOT_REQUIRED,
            Self::Absent => MCP_GATE_ATTESTATION_ABSENT,
        }
    }

    #[must_use]
    pub const fn attribution(self) -> &'static str {
        match self {
            Self::Approved => "gate:approved",
            Self::NotRequired => "gate:not_required",
            Self::Absent => "gate:absent",
        }
    }

    #[must_use]
    pub const fn claims_human_gate(self) -> bool {
        matches!(self, Self::Approved)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpGenerationEntry<'a> {
    pub policy_name: &'a str,
    pub definition_hash: &'a str,
    pub severity: &'a str,
    pub gate_requirement: &'a str,
}

#[must_use]
pub fn mcp_inventory_generation<'a>(
    policy_version: &str,
    entries: impl IntoIterator<Item = McpGenerationEntry<'a>>,
) -> String {
    let mut lines: Vec<String> = entries
        .into_iter()
        .map(|entry| {
            format!(
                "{}{GENERATION_FIELD_SEPARATOR}{}{GENERATION_FIELD_SEPARATOR}{}{GENERATION_FIELD_SEPARATOR}{}",
                entry.policy_name, entry.definition_hash, entry.severity, entry.gate_requirement
            )
        })
        .collect();
    lines.sort_unstable();
    lines.dedup();
    let mut hasher = Sha256::new();
    hasher.update(policy_version.as_bytes());
    hasher.update([0u8]);
    for line in lines {
        hasher.update(line.as_bytes());
        hasher.update(b"\n");
    }
    format!("{:x}", hasher.finalize())
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvedMcpAccessTool {
    #[serde(default)]
    pub mcp_server_id: String,
    pub wire_name: String,
    #[serde(default)]
    pub tool_name: String,
    #[serde(default)]
    pub definition_hash: String,
    pub severity: ellmgate_gateway_api::mcp::McpToolSeverity,
}

pub const MCP_REASON_USER_AUTHORIZATION_REQUIRED: &str = "user_authorization_required";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpUnavailableReason {
    UserAuthorizationRequired,
    CredentialUnavailable,
    ServerMisconfigured,
    ServerUnreachable,
    ExcludedByGovernance,
}

impl McpUnavailableReason {
    pub const ALL: [Self; 5] = [
        Self::UserAuthorizationRequired,
        Self::CredentialUnavailable,
        Self::ServerMisconfigured,
        Self::ServerUnreachable,
        Self::ExcludedByGovernance,
    ];

    #[must_use]
    pub const fn as_wire(self) -> &'static str {
        match self {
            Self::UserAuthorizationRequired => MCP_REASON_USER_AUTHORIZATION_REQUIRED,
            Self::CredentialUnavailable => "credential_unavailable",
            Self::ServerMisconfigured => "server_misconfigured",
            Self::ServerUnreachable => "server_unreachable",
            Self::ExcludedByGovernance => "excluded_by_governance",
        }
    }

    #[must_use]
    pub const fn is_user_authorisation(self) -> bool {
        matches!(self, Self::UserAuthorizationRequired)
    }

    #[must_use]
    pub const fn model_hint(self) -> &'static str {
        match self {
            Self::UserAuthorizationRequired => "the user must sign in to it from their client",
            Self::CredentialUnavailable => "the user's stored sign-in could not be used",
            Self::ServerMisconfigured => "an administrator must correct its configuration",
            Self::ServerUnreachable => "the gateway could not reach it",
            Self::ExcludedByGovernance => "policy is not offering any of its tools",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvedMcpAccessServer {
    #[serde(default)]
    pub mcp_server_id: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub credential_mode: String,
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    #[serde(default)]
    pub definition_hashes: HashMap<String, String>,
    #[serde(default)]
    pub unavailable_reason: Option<McpUnavailableReason>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvedMcpAccess {
    #[serde(default)]
    pub policy_version: String,
    #[serde(default)]
    pub policy_source: String,
    #[serde(default)]
    pub principal_status: String,
    #[serde(default)]
    pub servers: Vec<ResolvedMcpAccessServer>,
    #[serde(default)]
    pub allowed_tools: Vec<ResolvedMcpAccessTool>,
}

impl ResolvedMcpAccess {
    #[must_use]
    pub fn principal_is_active(&self) -> bool {
        self.principal_status == "active"
    }

    #[must_use]
    pub fn approved_definition_hash(&self, policy_name: &str) -> Option<&str> {
        self.allowed_tools
            .iter()
            .find(|tool| tool.wire_name == policy_name)
            .map(|tool| tool.definition_hash.as_str())
    }

    #[must_use]
    pub fn severity_for(
        &self,
        policy_name: &str,
    ) -> Option<ellmgate_gateway_api::mcp::McpToolSeverity> {
        self.allowed_tools
            .iter()
            .find(|tool| tool.wire_name == policy_name)
            .map(|tool| tool.severity)
    }

    #[must_use]
    pub fn server_names(&self) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        for server in &self.servers {
            let name = server.name.trim();
            if name.is_empty() || names.iter().any(|existing| existing == name) {
                continue;
            }
            names.push(name.to_string());
        }
        names
    }

    #[must_use]
    pub fn has_server(&self, server_name: &str) -> bool {
        let wanted = server_name.trim();
        !wanted.is_empty()
            && self
                .servers
                .iter()
                .any(|server| server.name.trim() == wanted)
    }

    #[must_use]
    pub fn allows(&self, policy_name: &str) -> bool {
        self.principal_is_active()
            && self
                .allowed_tools
                .iter()
                .any(|tool| tool.wire_name == policy_name)
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum McpIngestJsonError {
    #[error("mcp ingest json is malformed")]
    Malformed,
    #[error("mcp ingest json nesting is deeper than the supported limit")]
    DepthExceeded,
    #[error("mcp ingest json carries a number outside the binary64 range")]
    NumberOutOfRange,
}

struct IngestParser<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> IngestParser<'a> {
    const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.position).copied()
    }

    fn bump(&mut self) {
        self.position += 1;
    }

    fn skip_whitespace(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.bump();
        }
    }

    fn expect_byte(&mut self, expected: u8) -> Result<(), McpIngestJsonError> {
        if self.peek() == Some(expected) {
            self.bump();
            return Ok(());
        }
        Err(McpIngestJsonError::Malformed)
    }

    fn expect_keyword(&mut self, keyword: &str) -> Result<(), McpIngestJsonError> {
        let end = self.position + keyword.len();
        if self.bytes.get(self.position..end) == Some(keyword.as_bytes()) {
            self.position = end;
            return Ok(());
        }
        Err(McpIngestJsonError::Malformed)
    }

    fn parse_document(&mut self) -> Result<Value, McpIngestJsonError> {
        self.skip_whitespace();
        let value = self.parse_value(0)?;
        self.skip_whitespace();
        if self.position != self.bytes.len() {
            return Err(McpIngestJsonError::Malformed);
        }
        Ok(value)
    }

    fn parse_value(&mut self, depth: usize) -> Result<Value, McpIngestJsonError> {
        if depth > MAX_MCP_INGEST_DEPTH {
            return Err(McpIngestJsonError::DepthExceeded);
        }
        match self.peek().ok_or(McpIngestJsonError::Malformed)? {
            b'{' => self.parse_object(depth),
            b'[' => self.parse_array(depth),
            b'"' => Ok(Value::String(self.parse_string()?)),
            b't' => {
                self.expect_keyword("true")?;
                Ok(Value::Bool(true))
            }
            b'f' => {
                self.expect_keyword("false")?;
                Ok(Value::Bool(false))
            }
            b'n' => {
                self.expect_keyword("null")?;
                Ok(Value::Null)
            }
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(McpIngestJsonError::Malformed),
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<Value, McpIngestJsonError> {
        self.expect_byte(b'{')?;
        let mut members = Map::new();
        self.skip_whitespace();
        if self.peek() == Some(b'}') {
            self.bump();
            return Ok(Value::Object(members));
        }
        loop {
            self.skip_whitespace();
            let key = self.parse_string()?;
            self.skip_whitespace();
            self.expect_byte(b':')?;
            self.skip_whitespace();
            let value = self.parse_value(depth + 1)?;
            members.insert(key, value);
            self.skip_whitespace();
            match self.peek().ok_or(McpIngestJsonError::Malformed)? {
                b',' => self.bump(),
                b'}' => {
                    self.bump();
                    return Ok(Value::Object(members));
                }
                _ => return Err(McpIngestJsonError::Malformed),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<Value, McpIngestJsonError> {
        self.expect_byte(b'[')?;
        let mut items = Vec::new();
        self.skip_whitespace();
        if self.peek() == Some(b']') {
            self.bump();
            return Ok(Value::Array(items));
        }
        loop {
            self.skip_whitespace();
            items.push(self.parse_value(depth + 1)?);
            self.skip_whitespace();
            match self.peek().ok_or(McpIngestJsonError::Malformed)? {
                b',' => self.bump(),
                b']' => {
                    self.bump();
                    return Ok(Value::Array(items));
                }
                _ => return Err(McpIngestJsonError::Malformed),
            }
        }
    }

    fn parse_hex4(&mut self) -> Result<u32, McpIngestJsonError> {
        let end = self.position + 4;
        let digits = self
            .bytes
            .get(self.position..end)
            .ok_or(McpIngestJsonError::Malformed)?;
        let mut code = 0u32;
        for digit in digits {
            let nibble = match digit {
                b'0'..=b'9' => u32::from(digit - b'0'),
                b'a'..=b'f' => u32::from(digit - b'a') + 10,
                b'A'..=b'F' => u32::from(digit - b'A') + 10,
                _ => return Err(McpIngestJsonError::Malformed),
            };
            code = code * 16 + nibble;
        }
        self.position = end;
        Ok(code)
    }

    fn parse_escape(&mut self, out: &mut Vec<u8>) -> Result<(), McpIngestJsonError> {
        let escape = self.peek().ok_or(McpIngestJsonError::Malformed)?;
        self.bump();
        let literal = match escape {
            b'"' => b'"',
            b'\\' => b'\\',
            b'/' => b'/',
            b'b' => 0x08,
            b'f' => 0x0c,
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            b'u' => {
                let code = self.parse_hex4()?;
                let scalar = if (0xd800..0xdc00).contains(&code) {
                    self.expect_byte(b'\\')?;
                    self.expect_byte(b'u')?;
                    let low = self.parse_hex4()?;
                    if !(0xdc00..0xe000).contains(&low) {
                        return Err(McpIngestJsonError::Malformed);
                    }
                    0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
                } else if (0xdc00..0xe000).contains(&code) {
                    return Err(McpIngestJsonError::Malformed);
                } else {
                    code
                };
                let character = char::from_u32(scalar).ok_or(McpIngestJsonError::Malformed)?;
                let mut buffer = [0u8; 4];
                out.extend_from_slice(character.encode_utf8(&mut buffer).as_bytes());
                return Ok(());
            }
            _ => return Err(McpIngestJsonError::Malformed),
        };
        out.push(literal);
        Ok(())
    }

    fn parse_string(&mut self) -> Result<String, McpIngestJsonError> {
        self.expect_byte(b'"')?;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let byte = self.peek().ok_or(McpIngestJsonError::Malformed)?;
            match byte {
                b'"' => {
                    self.bump();
                    return String::from_utf8(out).map_err(|_| McpIngestJsonError::Malformed);
                }
                b'\\' => {
                    self.bump();
                    self.parse_escape(&mut out)?;
                }
                control if control < 0x20 => return Err(McpIngestJsonError::Malformed),
                plain => {
                    out.push(plain);
                    self.bump();
                }
            }
        }
    }

    fn scan_digits(&mut self) -> usize {
        let start = self.position;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.bump();
        }
        self.position - start
    }

    fn parse_number(&mut self) -> Result<Value, McpIngestJsonError> {
        let start = self.position;
        if self.peek() == Some(b'-') {
            self.bump();
        }
        match self.peek() {
            Some(b'0') => self.bump(),
            Some(b'1'..=b'9') => {
                self.scan_digits();
            }
            _ => return Err(McpIngestJsonError::Malformed),
        }
        let mut is_integer = true;
        if self.peek() == Some(b'.') {
            self.bump();
            if self.scan_digits() == 0 {
                return Err(McpIngestJsonError::Malformed);
            }
            is_integer = false;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.bump();
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.bump();
            }
            if self.scan_digits() == 0 {
                return Err(McpIngestJsonError::Malformed);
            }
            is_integer = false;
        }
        let literal = self
            .bytes
            .get(start..self.position)
            .and_then(|slice| std::str::from_utf8(slice).ok())
            .ok_or(McpIngestJsonError::Malformed)?;
        if is_integer {
            if let Ok(signed) = literal.parse::<i64>() {
                return Ok(Value::Number(Number::from(signed)));
            }
            if let Ok(unsigned) = literal.parse::<u64>() {
                return Ok(Value::Number(Number::from(unsigned)));
            }
        }
        let double: f64 = literal.parse().map_err(|_| McpIngestJsonError::Malformed)?;
        Number::from_f64(double)
            .map(Value::Number)
            .ok_or(McpIngestJsonError::NumberOutOfRange)
    }
}

pub fn parse_mcp_ingest_json(text: &str) -> Result<Value, McpIngestJsonError> {
    IngestParser::new(text.as_bytes()).parse_document()
}

struct RedactedCommand<'a>(&'a [String]);

impl fmt::Debug for RedactedCommand<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0.split_first() {
            None => write!(f, "[]"),
            Some((executable, rest)) => {
                write!(f, "[{executable:?}, <redacted {} arg(s)>]", rest.len())
            }
        }
    }
}

struct RedactedArgs<'a>(&'a [String]);

impl fmt::Debug for RedactedArgs<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "<redacted {} arg(s)>", self.0.len())
    }
}

struct RedactedSecretMap<'a>(&'a HashMap<String, String>);

impl fmt::Debug for RedactedSecretMap<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut keys: Vec<&str> = self.0.keys().map(String::as_str).collect();
        keys.sort_unstable();
        write!(f, "<redacted {} value(s), keys: {:?}>", self.0.len(), keys)
    }
}

impl fmt::Debug for ResolvedMcpServer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResolvedMcpServer")
            .field("name", &self.name)
            .field("server_type", &self.server_type)
            .field("url", &self.url)
            .field("slug", &self.slug)
            .field("mcp_server_id", &self.mcp_server_id)
            .field("credential_mode", &self.credential_mode)
            .field("command", &RedactedCommand(&self.command))
            .field("args", &RedactedArgs(&self.args))
            .field("env", &RedactedSecretMap(&self.env))
            .field("headers", &RedactedSecretMap(&self.headers))
            .field("connect_timeout_ms", &self.connect_timeout_ms)
            .field("tool_call_timeout_ms", &self.tool_call_timeout_ms)
            .field("annotation_trust", &self.annotation_trust)
            .field("capture_payloads", &self.capture_payloads)
            .finish()
    }
}

#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mcp_ingest_tests.rs"]
mod ingest_tests;
