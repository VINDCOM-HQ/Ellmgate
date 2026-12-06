use gateway_core::mcp::parse_mcp_ingest_json;
use serde::Serialize;
use serde_json::{Map, Value};

use super::McpToolError;
use crate::mcp_protocol::{METHOD_SERVER_DISCOVER, METHOD_TOOLS_CALL};

const JSON_RPC_VERSION: &str = "2.0";
const METHOD_INITIALIZE: &str = "initialize";
const METHOD_TOOLS_LIST: &str = "tools/list";

pub(crate) fn tool_arguments(text: &str) -> Result<Map<String, Value>, McpToolError> {
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match parse_mcp_ingest_json(text) {
        Ok(Value::Object(arguments)) => Ok(arguments),
        _ => Err(McpToolError::InvalidArguments),
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct CallToolParams<'a> {
    pub(crate) name: &'a str,
    pub(crate) arguments: &'a Map<String, Value>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum McpMethod<'a> {
    ToolsList,
    ServerDiscover,
    ToolsCall(CallToolParams<'a>),
}

impl<'a> McpMethod<'a> {
    pub(crate) const fn wire_name(&self) -> &'static str {
        match self {
            Self::ToolsList => METHOD_TOOLS_LIST,
            Self::ServerDiscover => METHOD_SERVER_DISCOVER,
            Self::ToolsCall(_) => METHOD_TOOLS_CALL,
        }
    }

    pub(crate) fn name_header_source(&self) -> Option<&'a str> {
        match self {
            Self::ToolsCall(params) if !params.name.is_empty() => Some(params.name),
            Self::ToolsList | Self::ServerDiscover | Self::ToolsCall(_) => None,
        }
    }

    const fn call(&self) -> Option<CallToolParams<'a>> {
        match self {
            Self::ToolsCall(params) => Some(*params),
            Self::ToolsList | Self::ServerDiscover => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub(crate) struct ClientCapabilities {}

#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct Implementation<'a> {
    name: &'a str,
    version: &'a str,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct RequestMeta<'a> {
    #[serde(rename = "io.modelcontextprotocol/protocolVersion")]
    protocol_version: &'a str,
    #[serde(rename = "io.modelcontextprotocol/clientInfo")]
    client_info: Implementation<'a>,
    #[serde(rename = "io.modelcontextprotocol/clientCapabilities")]
    client_capabilities: ClientCapabilities,
}

impl<'a> RequestMeta<'a> {
    pub(crate) const fn new(
        protocol_version: &'a str,
        client_name: &'a str,
        client_version: &'a str,
    ) -> Self {
        Self {
            protocol_version,
            client_info: Implementation {
                name: client_name,
                version: client_version,
            },
            client_capabilities: ClientCapabilities {},
        }
    }
}

#[derive(Debug, Serialize)]
struct RequestParams<'a> {
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    call: Option<CallToolParams<'a>>,
    #[serde(rename = "_meta", skip_serializing_if = "Option::is_none")]
    meta: Option<RequestMeta<'a>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct JsonRpcRequest<'a> {
    jsonrpc: &'static str,
    method: &'static str,
    params: RequestParams<'a>,
    id: u64,
}

impl<'a> JsonRpcRequest<'a> {
    pub(crate) const fn new(method: McpMethod<'a>, meta: Option<RequestMeta<'a>>, id: u64) -> Self {
        Self {
            jsonrpc: JSON_RPC_VERSION,
            method: method.wire_name(),
            params: RequestParams {
                call: method.call(),
                meta,
            },
            id,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InitializeParams<'a> {
    protocol_version: &'a str,
    capabilities: ClientCapabilities,
    client_info: Implementation<'a>,
}

#[derive(Debug, Serialize)]
pub(crate) struct InitializeRequest<'a> {
    jsonrpc: &'static str,
    method: &'static str,
    params: InitializeParams<'a>,
    id: u64,
}

impl<'a> InitializeRequest<'a> {
    pub(crate) const fn new(
        protocol_version: &'a str,
        client_name: &'a str,
        client_version: &'a str,
        id: u64,
    ) -> Self {
        Self {
            jsonrpc: JSON_RPC_VERSION,
            method: METHOD_INITIALIZE,
            params: InitializeParams {
                protocol_version,
                capabilities: ClientCapabilities {},
                client_info: Implementation {
                    name: client_name,
                    version: client_version,
                },
            },
            id,
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct JsonRpcNotification<'a> {
    jsonrpc: &'static str,
    method: &'a str,
}

impl<'a> JsonRpcNotification<'a> {
    pub(crate) const fn new(method: &'a str) -> Self {
        Self {
            jsonrpc: JSON_RPC_VERSION,
            method,
        }
    }
}

#[cfg(test)]
#[path = "wire_tests.rs"]
mod tests;
