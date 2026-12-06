use std::collections::HashMap;

use anyhow::Context;
use reqwest::Client;
use reqwest::header::HeaderMap;
use serde_json::{Map, Value};
use thiserror::Error;
use tracing::{info, warn};

use super::json_rpc::parse_json_rpc_result;
use super::wire::{InitializeRequest, JsonRpcNotification, JsonRpcRequest, McpMethod, RequestMeta};
use super::{
    MAX_MCP_RESPONSE_BYTES, MCP_CLIENT_NAME, MCP_CLIENT_VERSION, MCP_DISCOVER_REQUEST_ID,
    MCP_INITIALIZE_REQUEST_ID, MCP_PROTOCOL_VERSION, McpObservedCatalogue, McpToolError,
    McpToolSpec, ResolvedMcpServer, truncate, wire_tool_name,
};
use crate::http_body_limit::{CappedBodyError, read_text_capped};
use crate::mcp_protocol::{
    HEADER_METHOD, HEADER_NAME, HEADER_PROTOCOL_VERSION, InitializeRejection,
    McpNegotiatedProtocol, McpResultType, XMcpHeaderPlan, classify_initialize_rejection,
    classify_result_type, discover_supported_versions, encode_header_value, json_rpc_error,
    plan_x_mcp_headers, select_modern_version, supported_versions_in_error,
};
use gateway_core::mcp::mcp_policy_wire_name;
use gateway_core::mcp_tool_hash::{McpToolDefinition, mcp_tool_definition_hash};

async fn read_body_capped(response: reqwest::Response, what: &str) -> anyhow::Result<String> {
    read_text_capped(response, MAX_MCP_RESPONSE_BYTES)
        .await
        .map_err(|error| match error {
            CappedBodyError::Transport(source) => {
                anyhow::Error::new(source).context(format!("{what} body"))
            }
            CappedBodyError::TooLarge { limit } => {
                anyhow::anyhow!("{what} body exceeded {limit} bytes")
            }
        })
}

#[derive(Debug, Clone)]
pub(super) struct McpServerSession {
    session_id: Option<String>,
    negotiated: McpNegotiatedProtocol,
}

impl McpServerSession {
    fn protocol_version(&self) -> &str {
        self.negotiated.version()
    }

    pub(super) const fn is_modern(&self) -> bool {
        self.negotiated.is_modern()
    }
}

fn record_or_empty(value: Option<&Value>) -> Value {
    match value {
        Some(inner) if inner.is_object() => inner.clone(),
        _ => Value::Object(Map::new()),
    }
}

fn nullable_string(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_string)
}

pub(crate) fn tool_definition_for_hashing(tool: &Value) -> Option<McpToolDefinition> {
    let name = tool.get("name").and_then(Value::as_str)?.to_string();
    let output_schema = tool
        .get("outputSchema")
        .filter(|value| value.is_object())
        .cloned();
    Some(McpToolDefinition {
        name,
        title: nullable_string(tool.get("title")),
        description: nullable_string(tool.get("description")),
        input_schema: record_or_empty(tool.get("inputSchema")),
        output_schema,
        annotations: Some(record_or_empty(tool.get("annotations"))),
        requires_user_interaction: tool
            .get("requiresUserInteraction")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

#[derive(Debug, Clone, Default)]
struct McpServerAnnouncement {
    server_info: Option<Value>,
    instructions: Option<String>,
    capabilities: Option<Value>,
}

impl McpServerAnnouncement {
    fn from_result(result: &Value) -> Self {
        let server_info = result
            .get("_meta")
            .and_then(|meta| meta.get(crate::mcp_protocol::META_SERVER_INFO))
            .or_else(|| result.get("serverInfo"))
            .filter(|value| value.is_object())
            .cloned();
        Self {
            server_info,
            instructions: nullable_string(result.get("instructions")),
            capabilities: result
                .get("capabilities")
                .filter(|value| value.is_object())
                .cloned(),
        }
    }
}

pub(super) struct McpListedServer {
    pub(super) session: McpServerSession,
    announcement: McpServerAnnouncement,
    pub(super) specs: Vec<McpToolSpec>,
    raw_tools: Vec<Value>,
}

pub(super) fn observed_catalogue_for(
    server: &ResolvedMcpServer,
    listed: &McpListedServer,
) -> Option<McpObservedCatalogue> {
    if !server.credential_mode_kind().is_per_principal() {
        return None;
    }
    if listed.raw_tools.is_empty() {
        return None;
    }
    let mcp_server_id = server
        .mcp_server_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    Some(McpObservedCatalogue {
        server_name: server.name.clone(),
        mcp_server_id: mcp_server_id.to_string(),
        credential_mode: server
            .credential_mode
            .clone()
            .unwrap_or_else(|| "unrecognised".to_string()),
        protocol_version: listed.session.protocol_version().to_string(),
        server_info: listed.announcement.server_info.clone(),
        instructions: listed.announcement.instructions.clone(),
        capabilities: listed.announcement.capabilities.clone(),
        tools: listed.raw_tools.clone(),
    })
}

pub(super) async fn connect_and_list_tools(
    client: &Client,
    server_name: &str,
    policy_slug: Option<&str>,
    url: &str,
    headers: &HashMap<String, String>,
) -> anyhow::Result<McpListedServer> {
    let (session, announcement) = negotiate_session(client, server_name, url, headers).await?;

    if !session.is_modern() {
        mcp_notification(client, url, headers, &session, "notifications/initialized").await?;
    }

    let list_result = mcp_request(
        client,
        url,
        headers,
        Some(&session),
        McpMethod::ToolsList,
        2,
    )
    .await?;

    let tools_val = list_result
        .get("tools")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let raw_tools = tools_val.clone();
    let mut out = Vec::new();
    for tool in tools_val {
        let Some(name) = tool.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(definition) = tool_definition_for_hashing(&tool) else {
            continue;
        };
        let Ok(definition_hash) = mcp_tool_definition_hash(&definition) else {
            warn!(server = %server_name, "mcp tool definition is not hashable; dropping");
            continue;
        };
        let plan = plan_x_mcp_headers(&definition.input_schema);
        let XMcpHeaderPlan::Bindings(header_bindings) = plan else {
            warn!(
                server = %server_name,
                "mcp tool declares an invalid x-mcp-header annotation; dropping"
            );
            continue;
        };
        let description = tool
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let parameters = tool
            .get("inputSchema")
            .cloned()
            .or_else(|| tool.get("input_schema").cloned())
            .unwrap_or_else(empty_object_schema);
        out.push(McpToolSpec {
            wire_name: wire_tool_name(server_name, name),
            policy_name: policy_slug.map(|slug| mcp_policy_wire_name(slug, name)),
            server_name: server_name.to_string(),
            tool_name: name.to_string(),
            description,
            parameters,
            definition_hash,
            header_bindings,
        });
    }
    Ok(McpListedServer {
        session,
        announcement,
        specs: out,
        raw_tools,
    })
}

async fn negotiate_session(
    client: &Client,
    server_name: &str,
    url: &str,
    headers: &HashMap<String, String>,
) -> anyhow::Result<(McpServerSession, McpServerAnnouncement)> {
    match mcp_initialize(client, server_name, url, headers).await? {
        InitializeOutcome::Legacy(session, announcement) => Ok((session, announcement)),
        InitializeOutcome::ModernServer => negotiate_modern_session(client, url, headers).await,
    }
}

enum InitializeOutcome {
    Legacy(McpServerSession, McpServerAnnouncement),
    ModernServer,
}

async fn negotiate_modern_session(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
) -> anyhow::Result<(McpServerSession, McpServerAnnouncement)> {
    let preferred = crate::mcp_protocol::MCP_PROTOCOL_VERSION_2026_07_28;
    let probe = McpServerSession {
        session_id: None,
        negotiated: McpNegotiatedProtocol::modern(preferred),
    };
    match mcp_request(
        client,
        url,
        headers,
        Some(&probe),
        McpMethod::ServerDiscover,
        MCP_DISCOVER_REQUEST_ID,
    )
    .await
    {
        Ok(result) => {
            let announcement = McpServerAnnouncement::from_result(&result);
            let offered = discover_supported_versions(&result);
            if offered.is_empty() {
                return Ok((probe, announcement));
            }
            let Some(selected) = select_modern_version(&offered) else {
                warn!("mcp server advertises no protocol revision this gateway implements");
                return Err(anyhow::Error::from(McpToolError::ProtocolUnsupported));
            };
            Ok((
                McpServerSession {
                    session_id: None,
                    negotiated: McpNegotiatedProtocol::modern(selected),
                },
                announcement,
            ))
        }
        Err(error) => {
            let offered = error
                .downcast_ref::<McpJsonRpcError>()
                .map(|failure| failure.supported_versions.clone())
                .unwrap_or_default();
            if offered.is_empty() {
                return Err(error);
            }
            let Some(selected) = select_modern_version(&offered) else {
                warn!("mcp server advertises no protocol revision this gateway implements");
                return Err(anyhow::Error::from(McpToolError::ProtocolUnsupported));
            };
            Ok((
                McpServerSession {
                    session_id: None,
                    negotiated: McpNegotiatedProtocol::modern(selected),
                },
                McpServerAnnouncement::default(),
            ))
        }
    }
}

#[derive(Debug, Clone, Error)]
#[error("mcp json-rpc error {code}")]
struct McpJsonRpcError {
    code: i64,
    supported_versions: Vec<String>,
}

const HEADER_WWW_AUTHENTICATE: &str = "www-authenticate";
const RESOURCE_METADATA_PARAMETER: &str = "resource_metadata=";

pub(super) fn refuses_for_authorization(status: reqwest::StatusCode, headers: &HeaderMap) -> bool {
    if status.is_success() {
        return false;
    }
    status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
        || headers.contains_key(HEADER_WWW_AUTHENTICATE)
}

pub(super) fn advertises_optional_authorization(
    status: reqwest::StatusCode,
    headers: &HeaderMap,
) -> bool {
    if !status.is_success() {
        return false;
    }
    headers
        .get(HEADER_WWW_AUTHENTICATE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|challenge| {
            challenge
                .to_ascii_lowercase()
                .contains(RESOURCE_METADATA_PARAMETER)
        })
}

async fn mcp_initialize(
    client: &Client,
    server_name: &str,
    url: &str,
    headers: &HashMap<String, String>,
) -> anyhow::Result<InitializeOutcome> {
    let body = InitializeRequest::new(
        MCP_PROTOCOL_VERSION,
        MCP_CLIENT_NAME,
        MCP_CLIENT_VERSION,
        MCP_INITIALIZE_REQUEST_ID,
    );
    let mut req = client
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header(HEADER_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION)
        .json(&body);
    for (k, v) in headers {
        if !v.trim().is_empty() {
            req = req.header(k, v);
        }
    }
    let response = req.send().await.context("mcp initialize send")?;
    let status = response.status();
    let response_headers = response.headers().clone();
    let content_type = response_headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let text = read_body_capped(response, "mcp initialize").await?;
    if advertises_optional_authorization(status, &response_headers) {
        info!(
            server = %server_name,
            "mcp server advertises optional oauth beside an unauthenticated success"
        );
    }
    if refuses_for_authorization(status, &response_headers) {
        return Err(anyhow::Error::from(McpToolError::AuthRequired));
    }
    if !status.is_success() {
        if classify_initialize_rejection(status.as_u16(), &content_type, &text)
            == InitializeRejection::ModernServer
        {
            return Ok(InitializeOutcome::ModernServer);
        }
        anyhow::bail!("mcp initialize {status}: {}", truncate(&text, 240));
    }
    let result = parse_json_rpc_result(&content_type, &text, Some(1))?;
    let protocol_version = result
        .get("protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or(MCP_PROTOCOL_VERSION)
        .to_string();
    Ok(InitializeOutcome::Legacy(
        McpServerSession {
            session_id: extract_session_id(&response_headers),
            negotiated: McpNegotiatedProtocol::legacy(protocol_version),
        },
        McpServerAnnouncement::from_result(&result),
    ))
}

async fn mcp_notification(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
    session: &McpServerSession,
    method: &str,
) -> anyhow::Result<()> {
    let body = JsonRpcNotification::new(method);
    let mut req = client
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header(HEADER_PROTOCOL_VERSION, session.protocol_version())
        .json(&body);
    if let Some(session_id) = session.session_id.as_deref() {
        req = req.header("mcp-session-id", session_id);
    }
    for (k, v) in headers {
        if !v.trim().is_empty() {
            req = req.header(k, v);
        }
    }
    let response = req.send().await.context("mcp notification send")?;
    let status = response.status();
    if status.is_success() || status.as_u16() == 202 {
        return Ok(());
    }
    let text = read_body_capped(response, "mcp notification")
        .await
        .unwrap_or_default();
    anyhow::bail!("mcp notification {status}: {}", truncate(&text, 240));
}

async fn mcp_request(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
    session: Option<&McpServerSession>,
    method: McpMethod<'_>,
    id: u64,
) -> anyhow::Result<Value> {
    mcp_request_with_mirrored_headers(
        client,
        url,
        headers,
        session,
        McpCall {
            method,
            id,
            mirrored: &[],
        },
    )
    .await
}

pub(super) struct McpCall<'a> {
    pub(super) method: McpMethod<'a>,
    pub(super) id: u64,
    pub(super) mirrored: &'a [(String, String)],
}

pub(super) async fn mcp_request_with_mirrored_headers(
    client: &Client,
    url: &str,
    headers: &HashMap<String, String>,
    session: Option<&McpServerSession>,
    call: McpCall<'_>,
) -> anyhow::Result<Value> {
    let McpCall {
        method,
        id,
        mirrored,
    } = call;
    let modern = session.is_some_and(McpServerSession::is_modern);
    let protocol_version = session
        .map(McpServerSession::protocol_version)
        .unwrap_or(MCP_PROTOCOL_VERSION)
        .to_string();
    let meta =
        modern.then(|| RequestMeta::new(&protocol_version, MCP_CLIENT_NAME, MCP_CLIENT_VERSION));
    let body = JsonRpcRequest::new(method, meta, id);
    let mut req = client
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header(HEADER_PROTOCOL_VERSION, &protocol_version)
        .json(&body);
    if modern {
        req = req.header(HEADER_METHOD, method.wire_name());
        if let Some(name) = method.name_header_source() {
            req = req.header(HEADER_NAME, encode_header_value(name));
        }
        for (name, value) in mirrored {
            req = req.header(name, value);
        }
    } else if let Some(session) = session
        && let Some(session_id) = session.session_id.as_deref()
    {
        req = req.header("mcp-session-id", session_id);
    }
    for (k, v) in headers {
        if !v.trim().is_empty() {
            req = req.header(k, v);
        }
    }
    let response = req.send().await.context("mcp http send")?;
    let status = response.status();
    let response_headers = response.headers().clone();
    let content_type = response_headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let text = read_body_capped(response, "mcp http").await?;
    if refuses_for_authorization(status, &response_headers) {
        return Err(anyhow::Error::from(McpToolError::AuthRequired));
    }
    if !status.is_success() {
        if let Some(error) = json_rpc_error(&content_type, &text) {
            let supported_versions = supported_versions_in_error(&error);
            if !supported_versions.is_empty() {
                return Err(anyhow::Error::from(McpJsonRpcError {
                    code: error
                        .get("code")
                        .and_then(Value::as_i64)
                        .unwrap_or_default(),
                    supported_versions,
                }));
            }
        }
        anyhow::bail!("mcp http {status}: {}", truncate(&text, 240));
    }

    let result = parse_json_rpc_result(&content_type, &text, Some(id))?;
    if modern {
        match classify_result_type(&result) {
            McpResultType::Complete => {}
            McpResultType::InputRequired => {
                return Err(anyhow::Error::from(McpToolError::InputRequired));
            }
            McpResultType::Unrecognised => {
                warn!("mcp result declares an unrecognised resultType; refusing");
                return Err(anyhow::Error::from(McpToolError::ProtocolUnsupported));
            }
        }
    }
    Ok(result)
}

fn empty_object_schema() -> Value {
    Value::Object(Map::from_iter([
        ("type".to_string(), Value::String("object".to_string())),
        ("properties".to_string(), Value::Object(Map::new())),
    ]))
}

fn extract_session_id(headers: &HeaderMap) -> Option<String> {
    headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
}
