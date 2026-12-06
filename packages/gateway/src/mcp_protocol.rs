use std::collections::HashSet;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::{Map, Value};

pub const MCP_PROTOCOL_VERSION_2025_11_25: &str = "2025-11-25";
pub const MCP_PROTOCOL_VERSION_2026_07_28: &str = "2026-07-28";

pub const SUPPORTED_MCP_PROTOCOL_VERSIONS: [&str; 2] = [
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_PROTOCOL_VERSION_2025_11_25,
];

pub const JSONRPC_HEADER_MISMATCH: i64 = -32020;
pub const JSONRPC_MISSING_REQUIRED_CLIENT_CAPABILITY: i64 = -32021;
pub const JSONRPC_UNSUPPORTED_PROTOCOL_VERSION: i64 = -32022;
pub const JSONRPC_METHOD_NOT_FOUND: i64 = -32601;

pub const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
pub const META_CLIENT_INFO: &str = "io.modelcontextprotocol/clientInfo";
pub const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
pub const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";

pub const METHOD_SERVER_DISCOVER: &str = "server/discover";
pub const METHOD_TOOLS_CALL: &str = "tools/call";
pub const METHOD_RESOURCES_READ: &str = "resources/read";
pub const METHOD_PROMPTS_GET: &str = "prompts/get";

pub const HEADER_PROTOCOL_VERSION: &str = "mcp-protocol-version";
pub const HEADER_METHOD: &str = "mcp-method";
pub const HEADER_NAME: &str = "mcp-name";
pub const HEADER_PARAM_PREFIX: &str = "mcp-param-";

const RESULT_TYPE_KEY: &str = "resultType";
const RESULT_TYPE_COMPLETE: &str = "complete";
const RESULT_TYPE_INPUT_REQUIRED: &str = "input_required";

const BASE64_SENTINEL_PREFIX: &str = "=?base64?";
const BASE64_SENTINEL_SUFFIX: &str = "?=";

const X_MCP_HEADER: &str = "x-mcp-header";
const SCHEMA_PROPERTIES: &str = "properties";
const MAX_SCHEMA_DEPTH: usize = 32;
const MAX_SCHEMA_NODES: usize = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpProtocolEra {
    Legacy,
    Modern,
}

impl McpProtocolEra {
    #[must_use]
    pub const fn is_modern(self) -> bool {
        matches!(self, Self::Modern)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpNegotiatedProtocol {
    version: String,
    era: McpProtocolEra,
}

impl McpNegotiatedProtocol {
    #[must_use]
    pub fn legacy(version: impl Into<String>) -> Self {
        Self {
            version: version.into(),
            era: McpProtocolEra::Legacy,
        }
    }

    #[must_use]
    pub fn modern(version: impl Into<String>) -> Self {
        Self {
            version: version.into(),
            era: McpProtocolEra::Modern,
        }
    }

    #[must_use]
    pub fn version(&self) -> &str {
        &self.version
    }

    #[must_use]
    pub const fn era(&self) -> McpProtocolEra {
        self.era
    }

    #[must_use]
    pub const fn is_modern(&self) -> bool {
        self.era.is_modern()
    }
}

#[must_use]
pub fn is_modern_version(version: &str) -> bool {
    version == MCP_PROTOCOL_VERSION_2026_07_28
}

#[must_use]
pub fn select_modern_version(offered: &[String]) -> Option<&'static str> {
    SUPPORTED_MCP_PROTOCOL_VERSIONS
        .iter()
        .copied()
        .filter(|candidate| is_modern_version(candidate))
        .find(|candidate| offered.iter().any(|value| value.trim() == *candidate))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InitializeRejection {
    ModernServer,
    Unrecognised,
}

#[must_use]
pub fn classify_initialize_rejection(
    status: u16,
    content_type: &str,
    body: &str,
) -> InitializeRejection {
    if !(400..500).contains(&status) {
        return InitializeRejection::Unrecognised;
    }
    let Some(error) = json_rpc_error(content_type, body) else {
        return InitializeRejection::Unrecognised;
    };
    let code = error.get("code").and_then(Value::as_i64);
    let modern_code = matches!(
        code,
        Some(
            JSONRPC_HEADER_MISMATCH
                | JSONRPC_MISSING_REQUIRED_CLIENT_CAPABILITY
                | JSONRPC_UNSUPPORTED_PROTOCOL_VERSION
                | JSONRPC_METHOD_NOT_FOUND
        )
    );
    if modern_code || !supported_versions_in_error(&error).is_empty() {
        return InitializeRejection::ModernServer;
    }
    InitializeRejection::Unrecognised
}

#[must_use]
pub fn supported_versions_in_error(error: &Value) -> Vec<String> {
    error
        .get("data")
        .and_then(|data| data.get("supported"))
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub fn event_stream_payloads(body: &str) -> Result<Vec<String>, ellmgate_sse::ParseError> {
    let mut parser = ellmgate_sse::Parser::new(ellmgate_sse::Limits::default());
    let mut events = parser.push(body.as_bytes())?;
    events.extend(parser.finish());
    Ok(events.into_iter().map(|event| event.data).collect())
}

#[must_use]
pub fn json_rpc_error(content_type: &str, body: &str) -> Option<Value> {
    let document: Value = if ellmgate_sse::is_event_stream(Some(content_type)) {
        event_stream_payloads(body)
            .ok()?
            .iter()
            .filter_map(|payload| serde_json::from_str::<Value>(payload.trim()).ok())
            .find(|value| value.get("error").is_some())?
    } else {
        serde_json::from_str(body.trim()).ok()?
    };
    document
        .get("error")
        .filter(|error| error.is_object())
        .cloned()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpResultType {
    Complete,
    InputRequired,
    Unrecognised,
}

#[must_use]
pub fn classify_result_type(result: &Value) -> McpResultType {
    match result.get(RESULT_TYPE_KEY).and_then(Value::as_str) {
        None => McpResultType::Complete,
        Some(RESULT_TYPE_COMPLETE) => McpResultType::Complete,
        Some(RESULT_TYPE_INPUT_REQUIRED) => McpResultType::InputRequired,
        Some(_) => McpResultType::Unrecognised,
    }
}

#[must_use]
pub fn discover_supported_versions(result: &Value) -> Vec<String> {
    result
        .get("supportedVersions")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[must_use]
pub fn encode_header_value(raw: &str) -> String {
    if is_plain_header_safe(raw) {
        return raw.to_string();
    }
    format!(
        "{BASE64_SENTINEL_PREFIX}{}{BASE64_SENTINEL_SUFFIX}",
        BASE64_STANDARD.encode(raw.as_bytes())
    )
}

fn is_plain_header_safe(raw: &str) -> bool {
    if raw.is_empty() {
        return false;
    }
    if raw.starts_with(BASE64_SENTINEL_PREFIX) && raw.ends_with(BASE64_SENTINEL_SUFFIX) {
        return false;
    }
    if raw.starts_with([' ', '\t']) || raw.ends_with([' ', '\t']) {
        return false;
    }
    raw.chars()
        .all(|c| c == '\t' || ('\u{20}'..='\u{7e}').contains(&c))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XMcpHeaderBinding {
    pub header_suffix: String,
    pub path: Vec<String>,
}

impl XMcpHeaderBinding {
    #[must_use]
    pub fn header_name(&self) -> String {
        format!("{HEADER_PARAM_PREFIX}{}", self.header_suffix.to_lowercase())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XMcpHeaderPlan {
    Bindings(Vec<XMcpHeaderBinding>),
    Invalid,
}

impl XMcpHeaderPlan {
    #[must_use]
    pub const fn is_invalid(&self) -> bool {
        matches!(self, Self::Invalid)
    }

    #[must_use]
    pub fn bindings(&self) -> &[XMcpHeaderBinding] {
        match self {
            Self::Bindings(bindings) => bindings,
            Self::Invalid => &[],
        }
    }
}

struct XMcpHeaderWalk {
    bindings: Vec<XMcpHeaderBinding>,
    used_suffixes: HashSet<String>,
    invalid: bool,
    nodes: usize,
}

#[must_use]
pub fn plan_x_mcp_headers(input_schema: &Value) -> XMcpHeaderPlan {
    let mut walk = XMcpHeaderWalk {
        bindings: Vec::new(),
        used_suffixes: HashSet::new(),
        invalid: false,
        nodes: 0,
    };
    walk_schema(&mut walk, input_schema, &mut Vec::new(), true, 0);
    if walk.invalid {
        return XMcpHeaderPlan::Invalid;
    }
    walk.bindings.sort_by(|a, b| a.path.cmp(&b.path));
    XMcpHeaderPlan::Bindings(walk.bindings)
}

fn walk_schema(
    walk: &mut XMcpHeaderWalk,
    node: &Value,
    path: &mut Vec<String>,
    reachable: bool,
    depth: usize,
) {
    if walk.invalid || depth > MAX_SCHEMA_DEPTH || walk.nodes >= MAX_SCHEMA_NODES {
        return;
    }
    walk.nodes += 1;
    match node {
        Value::Object(map) => {
            if map.contains_key(X_MCP_HEADER) {
                if reachable && depth > 0 {
                    record_binding(walk, map, path);
                } else {
                    walk.invalid = true;
                    return;
                }
            }
            for (key, child) in map {
                if key == X_MCP_HEADER {
                    continue;
                }
                if key == SCHEMA_PROPERTIES && reachable {
                    let Value::Object(properties) = child else {
                        walk_schema(walk, child, path, false, depth + 1);
                        continue;
                    };
                    for (name, property) in properties {
                        path.push(name.clone());
                        walk_schema(walk, property, path, true, depth + 1);
                        path.pop();
                        if walk.invalid {
                            return;
                        }
                    }
                } else {
                    walk_schema(walk, child, path, false, depth + 1);
                }
                if walk.invalid {
                    return;
                }
            }
        }
        Value::Array(entries) => {
            for entry in entries {
                walk_schema(walk, entry, path, false, depth + 1);
                if walk.invalid {
                    return;
                }
            }
        }
        _ => {}
    }
}

fn record_binding(walk: &mut XMcpHeaderWalk, node: &Map<String, Value>, path: &[String]) {
    let Some(suffix) = node.get(X_MCP_HEADER).and_then(Value::as_str) else {
        walk.invalid = true;
        return;
    };
    if !is_http_token(suffix) {
        walk.invalid = true;
        return;
    }
    if !walk.used_suffixes.insert(suffix.to_lowercase()) {
        walk.invalid = true;
        return;
    }
    if !is_header_mirrorable_type(node.get("type")) {
        walk.invalid = true;
        return;
    }
    walk.bindings.push(XMcpHeaderBinding {
        header_suffix: suffix.to_string(),
        path: path.to_vec(),
    });
}

fn is_header_mirrorable_type(declared: Option<&Value>) -> bool {
    matches!(
        declared.and_then(Value::as_str),
        Some("string" | "integer" | "boolean")
    )
}

fn is_http_token(value: &str) -> bool {
    !value.is_empty() && value.chars().all(is_tchar)
}

const fn is_tchar(c: char) -> bool {
    c.is_ascii_alphanumeric()
        || matches!(
            c,
            '!' | '#'
                | '$'
                | '%'
                | '&'
                | '\''
                | '*'
                | '+'
                | '-'
                | '.'
                | '^'
                | '_'
                | '`'
                | '|'
                | '~'
        )
}

#[must_use]
pub fn mirror_header_values(
    bindings: &[XMcpHeaderBinding],
    arguments: &Map<String, Value>,
) -> Vec<(String, String)> {
    bindings
        .iter()
        .filter_map(|binding| {
            let value = resolve_path(arguments, &binding.path)?;
            let rendered = render_header_value(value)?;
            Some((binding.header_name(), encode_header_value(&rendered)))
        })
        .collect()
}

fn resolve_path<'a>(root: &'a Map<String, Value>, path: &[String]) -> Option<&'a Value> {
    let (first, rest) = path.split_first()?;
    rest.iter()
        .try_fold(root.get(first)?, |cursor, segment| cursor.get(segment))
}

fn render_header_value(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Bool(flag) => Some(if *flag { "true" } else { "false" }.to_string()),
        Value::Number(number) => number.as_i64().map(|integer| integer.to_string()),
        _ => None,
    }
}

#[cfg(test)]
#[path = "mcp_protocol_tests.rs"]
mod tests;
