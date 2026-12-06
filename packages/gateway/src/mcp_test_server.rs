use std::fmt;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use uuid::Uuid;

pub const MCP_TEST_ENDPOINT_PATH: &str = "/mcp";
pub const MCP_TEST_PROTECTED_RESOURCE_PATH: &str = "/.well-known/oauth-protected-resource/mcp";

const METHOD_INITIALIZE: &str = "initialize";
const METHOD_INITIALIZED: &str = "notifications/initialized";
const METHOD_TOOLS_LIST: &str = "tools/list";
const METHOD_TOOLS_CALL: &str = "tools/call";

const REDACTED: &str = "<redacted>";

#[derive(Clone, Debug)]
pub enum McpToolBehaviour {
    Text(String),
    ToolError(String),
    Oversized { bytes: usize },
    Slow { delay: Duration, text: String },
    Unauthorized,
    InputRequired,
    UnrecognisedResultType(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpTestRevision {
    Legacy,
    Modern,
}

impl McpTestRevision {
    #[must_use]
    pub const fn is_modern(self) -> bool {
        matches!(self, Self::Modern)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpDiscoverPosture {
    VersionChecked,
    AlwaysAnswers,
}

impl Default for McpToolBehaviour {
    fn default() -> Self {
        Self::Text("ok".to_string())
    }
}

#[derive(Clone, Debug)]
pub struct McpTestTool {
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub input_schema: Value,
    pub output_schema: Option<Value>,
    pub annotations: Option<Value>,
    pub requires_user_interaction: bool,
    pub behaviour: McpToolBehaviour,
}

impl McpTestTool {
    #[must_use]
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            title: None,
            description: Some(format!("{name} description")),
            input_schema: json!({ "type": "object", "properties": {} }),
            output_schema: None,
            annotations: None,
            requires_user_interaction: false,
            behaviour: McpToolBehaviour::default(),
        }
    }

    #[must_use]
    pub fn with_description(mut self, description: &str) -> Self {
        self.description = Some(description.to_string());
        self
    }

    #[must_use]
    pub fn with_input_schema(mut self, schema: Value) -> Self {
        self.input_schema = schema;
        self
    }

    #[must_use]
    pub fn with_output_schema(mut self, schema: Value) -> Self {
        self.output_schema = Some(schema);
        self
    }

    #[must_use]
    pub fn with_annotations(mut self, annotations: Value) -> Self {
        self.annotations = Some(annotations);
        self
    }

    #[must_use]
    pub fn requiring_user_interaction(mut self) -> Self {
        self.requires_user_interaction = true;
        self
    }

    #[must_use]
    pub fn answering(mut self, behaviour: McpToolBehaviour) -> Self {
        self.behaviour = behaviour;
        self
    }

    fn listing(&self) -> Value {
        let mut entry = json!({
            "name": self.name,
            "inputSchema": self.input_schema,
        });
        let Some(map) = entry.as_object_mut() else {
            return entry;
        };
        if let Some(title) = &self.title {
            map.insert("title".to_string(), json!(title));
        }
        if let Some(description) = &self.description {
            map.insert("description".to_string(), json!(description));
        }
        if let Some(schema) = &self.output_schema {
            map.insert("outputSchema".to_string(), schema.clone());
        }
        if let Some(annotations) = &self.annotations {
            map.insert("annotations".to_string(), annotations.clone());
        }
        if self.requires_user_interaction {
            map.insert("requiresUserInteraction".to_string(), json!(true));
        }
        entry
    }
}

#[derive(Clone, Debug)]
pub enum McpTestAuth {
    Open,
    BearerRequired { token: String },
}

impl McpTestAuth {
    #[must_use]
    pub fn bearer(token: &str) -> Self {
        Self::BearerRequired {
            token: token.to_string(),
        }
    }

    fn accepts(&self, presented: Option<&str>) -> bool {
        match self {
            Self::Open => true,
            Self::BearerRequired { token } => {
                presented.is_some_and(|value| value == format!("Bearer {token}"))
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpTestTransport {
    Json,
    Sse,
}

#[derive(Clone, Debug)]
pub struct McpTestServerConfig {
    pub tools: Vec<McpTestTool>,
    pub auth: McpTestAuth,
    pub transport: McpTestTransport,
    pub authorization_servers: Vec<String>,
    pub revision: McpTestRevision,
    pub supported_versions: Vec<String>,
    pub discover_posture: McpDiscoverPosture,
    pub advisory_authorization_challenge: bool,
}

impl Default for McpTestServerConfig {
    fn default() -> Self {
        Self {
            tools: Vec::new(),
            auth: McpTestAuth::Open,
            transport: McpTestTransport::Json,
            authorization_servers: Vec::new(),
            revision: McpTestRevision::Legacy,
            supported_versions: Vec::new(),
            discover_posture: McpDiscoverPosture::VersionChecked,
            advisory_authorization_challenge: false,
        }
    }
}

impl McpTestServerConfig {
    #[must_use]
    pub fn modern(tools: Vec<McpTestTool>) -> Self {
        Self {
            tools,
            revision: McpTestRevision::Modern,
            ..Self::default()
        }
    }

    #[must_use]
    pub fn advertising(mut self, versions: &[&str]) -> Self {
        self.supported_versions = versions.iter().map(|value| (*value).to_string()).collect();
        self
    }

    #[must_use]
    pub const fn discovering(mut self, posture: McpDiscoverPosture) -> Self {
        self.discover_posture = posture;
        self
    }

    #[must_use]
    pub const fn advertising_optional_authorization(mut self) -> Self {
        self.advisory_authorization_challenge = true;
        self
    }
}

#[derive(Clone)]
pub struct RecordedMcpRequest {
    pub method: String,
    pub tool: Option<String>,
    pub arguments: Option<Value>,
    pub protocol_version: Option<String>,
    pub session_id: Option<String>,
    pub authorization: Option<String>,
    pub refused_unauthorized: bool,
    pub method_header: Option<String>,
    pub name_header: Option<String>,
    pub param_headers: Vec<(String, String)>,
    pub meta: Option<Value>,
}

impl RecordedMcpRequest {
    #[must_use]
    pub fn authorization(&self) -> Option<&str> {
        self.authorization.as_deref()
    }

    #[must_use]
    pub fn has_authorization(&self) -> bool {
        self.authorization.is_some()
    }

    #[must_use]
    pub fn meta_protocol_version(&self) -> Option<String> {
        self.meta
            .as_ref()?
            .get("io.modelcontextprotocol/protocolVersion")
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    #[must_use]
    pub fn declares_client_capabilities(&self) -> bool {
        self.meta.as_ref().is_some_and(|meta| {
            meta.get("io.modelcontextprotocol/clientCapabilities")
                .is_some_and(Value::is_object)
        })
    }

    #[must_use]
    pub fn param_header(&self, name: &str) -> Option<&str> {
        self.param_headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

impl fmt::Debug for RecordedMcpRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RecordedMcpRequest")
            .field("method", &self.method)
            .field("tool", &self.tool)
            .field("protocol_version", &self.protocol_version)
            .field("session_id", &self.session_id)
            .field("method_header", &self.method_header)
            .field("name_header", &self.name_header)
            .field("param_headers", &self.param_headers)
            .field(
                "authorization",
                &self.authorization.as_ref().map(|_| REDACTED),
            )
            .field("refused_unauthorized", &self.refused_unauthorized)
            .finish()
    }
}

struct McpTestServerState {
    tools: Mutex<Vec<McpTestTool>>,
    auth: Mutex<McpTestAuth>,
    transport: Mutex<McpTestTransport>,
    authorization_servers: Mutex<Vec<String>>,
    requests: Mutex<Vec<RecordedMcpRequest>>,
    session_id: String,
    origin: String,
    revision: McpTestRevision,
    supported_versions: Vec<String>,
    discover_posture: McpDiscoverPosture,
    advisory_authorization_challenge: Mutex<bool>,
}

impl McpTestServerState {
    fn supports(&self, version: &str) -> bool {
        self.supported_versions.iter().any(|value| value == version)
    }
}

pub struct McpTestServer {
    state: Arc<McpTestServerState>,
    url: String,
    origin: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for McpTestServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl McpTestServer {
    pub async fn start(tools: Vec<McpTestTool>) -> std::io::Result<Self> {
        Self::start_with(McpTestServerConfig {
            tools,
            ..McpTestServerConfig::default()
        })
        .await
    }

    pub async fn start_with(config: McpTestServerConfig) -> std::io::Result<Self> {
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
        let port = listener.local_addr()?.port();
        let origin = format!("http://127.0.0.1:{port}");

        let supported_versions = if config.supported_versions.is_empty() {
            match config.revision {
                McpTestRevision::Legacy => vec![crate::mcp::MCP_PROTOCOL_VERSION.to_string()],
                McpTestRevision::Modern => {
                    vec![crate::mcp_protocol::MCP_PROTOCOL_VERSION_2026_07_28.to_string()]
                }
            }
        } else {
            config.supported_versions.clone()
        };

        let state = Arc::new(McpTestServerState {
            tools: Mutex::new(config.tools),
            auth: Mutex::new(config.auth),
            transport: Mutex::new(config.transport),
            authorization_servers: Mutex::new(config.authorization_servers),
            requests: Mutex::new(Vec::new()),
            session_id: format!("mcp-session-{}", Uuid::new_v4()),
            origin: origin.clone(),
            revision: config.revision,
            supported_versions,
            discover_posture: config.discover_posture,
            advisory_authorization_challenge: Mutex::new(config.advisory_authorization_challenge),
        });

        let router = Router::new()
            .route(MCP_TEST_ENDPOINT_PATH, post(handle_rpc))
            .route(
                MCP_TEST_PROTECTED_RESOURCE_PATH,
                get(handle_protected_resource),
            )
            .with_state(state.clone());

        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        Ok(Self {
            state,
            url: format!("{origin}{MCP_TEST_ENDPOINT_PATH}"),
            origin,
            task,
        })
    }

    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }

    #[must_use]
    pub fn origin(&self) -> &str {
        &self.origin
    }

    #[must_use]
    pub fn protected_resource_url(&self) -> String {
        format!("{}{MCP_TEST_PROTECTED_RESOURCE_PATH}", self.origin)
    }

    #[must_use]
    pub fn session_id(&self) -> &str {
        &self.state.session_id
    }

    pub fn set_tools(&self, tools: Vec<McpTestTool>) {
        if let Ok(mut guard) = self.state.tools.lock() {
            *guard = tools;
        }
    }

    pub fn set_auth(&self, auth: McpTestAuth) {
        if let Ok(mut guard) = self.state.auth.lock() {
            *guard = auth;
        }
    }

    pub fn set_transport(&self, transport: McpTestTransport) {
        if let Ok(mut guard) = self.state.transport.lock() {
            *guard = transport;
        }
    }

    pub fn set_advisory_authorization_challenge(&self, advertise: bool) {
        if let Ok(mut guard) = self.state.advisory_authorization_challenge.lock() {
            *guard = advertise;
        }
    }

    pub fn set_authorization_servers(&self, servers: Vec<String>) {
        if let Ok(mut guard) = self.state.authorization_servers.lock() {
            *guard = servers;
        }
    }

    #[must_use]
    pub fn requests(&self) -> Vec<RecordedMcpRequest> {
        self.state
            .requests
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn methods(&self) -> Vec<String> {
        self.requests()
            .into_iter()
            .map(|request| request.method)
            .collect()
    }

    #[must_use]
    pub fn tool_calls(&self) -> Vec<RecordedMcpRequest> {
        self.requests()
            .into_iter()
            .filter(|request| request.method == METHOD_TOOLS_CALL)
            .collect()
    }

    #[must_use]
    pub fn tool_call_count(&self) -> usize {
        self.tool_calls().len()
    }

    pub fn forget_requests(&self) {
        if let Ok(mut guard) = self.state.requests.lock() {
            guard.clear();
        }
    }
}

fn header_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn unauthorized(state: &McpTestServerState) -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(
            "www-authenticate",
            format!(
                "Bearer resource_metadata=\"{}{MCP_TEST_PROTECTED_RESOURCE_PATH}\"",
                state.origin
            ),
        )],
        axum::Json(json!({
            "error": "invalid_token",
            "error_description": "authorisation is required for this resource",
        })),
    )
        .into_response()
}

fn advisory_challenge(state: &McpTestServerState) -> Option<(&'static str, String)> {
    let advertise = state
        .advisory_authorization_challenge
        .lock()
        .map(|guard| *guard)
        .unwrap_or(false);
    if !advertise {
        return None;
    }
    Some((
        "www-authenticate",
        format!(
            "Bearer resource_metadata=\"{}{MCP_TEST_PROTECTED_RESOURCE_PATH}\"",
            state.origin
        ),
    ))
}

fn with_advisory_challenge(state: &McpTestServerState, response: Response) -> Response {
    let Some((name, value)) = advisory_challenge(state) else {
        return response;
    };
    let Ok(header) = axum::http::HeaderValue::from_str(&value) else {
        return response;
    };
    let mut response = response;
    response.headers_mut().insert(name, header);
    response
}

fn framed(state: &McpTestServerState, id: Option<&Value>, payload: Value) -> Response {
    let mut envelope = json!({ "jsonrpc": "2.0", "result": payload });
    if let (Some(id), Some(map)) = (id, envelope.as_object_mut()) {
        map.insert("id".to_string(), id.clone());
    }
    let transport = state
        .transport
        .lock()
        .map(|guard| *guard)
        .unwrap_or(McpTestTransport::Json);
    let response = match transport {
        McpTestTransport::Json => (
            StatusCode::OK,
            [("content-type", "application/json")],
            envelope.to_string(),
        )
            .into_response(),
        McpTestTransport::Sse => (
            StatusCode::OK,
            [("content-type", "text/event-stream")],
            format!("event: message\ndata: {envelope}\n\n"),
        )
            .into_response(),
    };
    with_advisory_challenge(state, response)
}

fn rpc_error(id: Option<&Value>, code: i64, message: &str) -> Response {
    let mut envelope = json!({
        "jsonrpc": "2.0",
        "error": { "code": code, "message": message },
    });
    if let (Some(id), Some(map)) = (id, envelope.as_object_mut()) {
        map.insert("id".to_string(), id.clone());
    }
    (
        StatusCode::OK,
        [("content-type", "application/json")],
        envelope.to_string(),
    )
        .into_response()
}

fn tool_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    })
}

async fn handle_protected_resource(State(state): State<Arc<McpTestServerState>>) -> Response {
    let servers = state
        .authorization_servers
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    axum::Json(json!({
        "resource": format!("{}{MCP_TEST_ENDPOINT_PATH}", state.origin),
        "authorization_servers": servers,
        "scopes_supported": ["read", "write"],
        "bearer_methods_supported": ["header"],
    }))
    .into_response()
}

async fn handle_rpc(
    State(state): State<Arc<McpTestServerState>>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let document: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let method = document
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let id = document.get("id").cloned();
    let params = document.get("params").cloned().unwrap_or(Value::Null);
    let authorization = header_value(&headers, "authorization");

    let authorised = state
        .auth
        .lock()
        .map(|guard| guard.accepts(authorization.as_deref()))
        .unwrap_or(false);

    let tool_name = params
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_string);

    if let Ok(mut guard) = state.requests.lock() {
        guard.push(RecordedMcpRequest {
            method: method.clone(),
            tool: tool_name.clone(),
            arguments: params.get("arguments").cloned(),
            protocol_version: header_value(&headers, "mcp-protocol-version"),
            session_id: header_value(&headers, "mcp-session-id"),
            authorization: authorization.clone(),
            refused_unauthorized: !authorised,
            method_header: header_value(&headers, "mcp-method"),
            name_header: header_value(&headers, "mcp-name"),
            param_headers: mirrored_param_headers(&headers),
            meta: params.get("_meta").cloned(),
        });
    }

    if !authorised {
        return unauthorized(&state);
    }

    if state.revision.is_modern() {
        return handle_modern_rpc(&state, &headers, &method, id.as_ref(), &params, tool_name).await;
    }

    match method.as_str() {
        METHOD_INITIALIZE => (
            StatusCode::OK,
            [("mcp-session-id", state.session_id.clone())],
            framed(
                &state,
                id.as_ref(),
                json!({
                    "protocolVersion": crate::mcp::MCP_PROTOCOL_VERSION,
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": { "name": "mock-mcp-server", "version": "0.1.0" },
                }),
            ),
        )
            .into_response(),
        METHOD_INITIALIZED => with_advisory_challenge(&state, StatusCode::ACCEPTED.into_response()),
        METHOD_TOOLS_LIST => {
            let tools = state
                .tools
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();
            let listing: Vec<Value> = tools.iter().map(McpTestTool::listing).collect();
            framed(&state, id.as_ref(), json!({ "tools": listing }))
        }
        METHOD_TOOLS_CALL => {
            let tools = state
                .tools
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();
            let Some(tool) = tool_name
                .as_deref()
                .and_then(|name| tools.iter().find(|tool| tool.name == name))
            else {
                return rpc_error(id.as_ref(), -32602, "unknown tool");
            };
            match tool.behaviour.clone() {
                McpToolBehaviour::Text(text) => {
                    framed(&state, id.as_ref(), tool_result(text, false))
                }
                McpToolBehaviour::ToolError(text) => {
                    framed(&state, id.as_ref(), tool_result(text, true))
                }
                McpToolBehaviour::Oversized { bytes } => {
                    framed(&state, id.as_ref(), tool_result("x".repeat(bytes), false))
                }
                McpToolBehaviour::Slow { delay, text } => {
                    tokio::time::sleep(delay).await;
                    framed(&state, id.as_ref(), tool_result(text, false))
                }
                McpToolBehaviour::Unauthorized => unauthorized(&state),
                McpToolBehaviour::InputRequired => {
                    framed(&state, id.as_ref(), input_required_result())
                }
                McpToolBehaviour::UnrecognisedResultType(label) => framed(
                    &state,
                    id.as_ref(),
                    json!({ "resultType": label, "content": [] }),
                ),
            }
        }
        _ => rpc_error(id.as_ref(), -32601, "method not found"),
    }
}

fn input_required_result() -> Value {
    json!({
        "resultType": "input_required",
        "inputRequests": [{
            "method": "elicitation/create",
            "params": { "message": "who are you?" }
        }]
    })
}

fn mirrored_param_headers(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = headers
        .iter()
        .filter_map(|(name, value)| {
            let name = name.as_str().to_ascii_lowercase();
            name.strip_prefix("mcp-param-")?;
            Some((name, value.to_str().ok()?.to_string()))
        })
        .collect();
    out.sort();
    out
}

fn decode_header_value(raw: &str) -> Option<String> {
    let Some(encoded) = raw
        .strip_prefix("=?base64?")
        .and_then(|rest| rest.strip_suffix("?="))
    else {
        return Some(raw.to_string());
    };
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded).ok()?;
    String::from_utf8(bytes).ok()
}

fn modern_error(
    state: &McpTestServerState,
    id: Option<&Value>,
    code: i64,
    message: &str,
) -> Response {
    let mut error = json!({ "code": code, "message": message });
    if let Some(map) = error.as_object_mut() {
        map.insert(
            "data".to_string(),
            json!({ "supported": state.supported_versions.clone() }),
        );
    }
    let mut envelope = json!({ "jsonrpc": "2.0", "error": error });
    if let (Some(id), Some(map)) = (id, envelope.as_object_mut()) {
        map.insert("id".to_string(), id.clone());
    }
    (
        StatusCode::BAD_REQUEST,
        [("content-type", "application/json")],
        envelope.to_string(),
    )
        .into_response()
}

fn modern_method_not_found(id: Option<&Value>) -> Response {
    let mut envelope = json!({
        "jsonrpc": "2.0",
        "error": { "code": -32601, "message": "method not found" },
    });
    if let (Some(id), Some(map)) = (id, envelope.as_object_mut()) {
        map.insert("id".to_string(), id.clone());
    }
    (
        StatusCode::NOT_FOUND,
        [("content-type", "application/json")],
        envelope.to_string(),
    )
        .into_response()
}

fn with_server_identity(mut payload: Value) -> Value {
    if let Some(map) = payload.as_object_mut() {
        map.entry("resultType".to_string())
            .or_insert_with(|| json!("complete"));
        map.insert(
            "_meta".to_string(),
            json!({
                "io.modelcontextprotocol/serverInfo": {
                    "name": "mock-mcp-server",
                    "version": "0.1.0"
                }
            }),
        );
    }
    payload
}

fn cacheable(mut payload: Value) -> Value {
    if let Some(map) = payload.as_object_mut() {
        map.insert("ttlMs".to_string(), json!(60_000));
        map.insert("cacheScope".to_string(), json!("private"));
    }
    payload
}

async fn handle_modern_rpc(
    state: &Arc<McpTestServerState>,
    headers: &HeaderMap,
    method: &str,
    id: Option<&Value>,
    params: &Value,
    tool_name: Option<String>,
) -> Response {
    let Some(method_header) = header_value(headers, "mcp-method") else {
        return modern_error(state, id, -32020, "Mcp-Method header is required");
    };
    if method_header != method {
        return modern_error(
            state,
            id,
            -32020,
            "Mcp-Method does not match the body method",
        );
    }
    let Some(header_version) = header_value(headers, "mcp-protocol-version") else {
        return modern_error(state, id, -32020, "MCP-Protocol-Version header is required");
    };

    let expected_name = match method {
        METHOD_TOOLS_CALL | "prompts/get" => params
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string),
        "resources/read" => params
            .get("uri")
            .and_then(Value::as_str)
            .map(str::to_string),
        _ => None,
    };
    if let Some(expected) = expected_name {
        let Some(presented) =
            header_value(headers, "mcp-name").and_then(|raw| decode_header_value(&raw))
        else {
            return modern_error(state, id, -32020, "Mcp-Name header is required");
        };
        if presented != expected {
            return modern_error(state, id, -32020, "Mcp-Name does not match the body value");
        }
    }

    let meta = params.get("_meta");
    let Some(meta_version) = meta
        .and_then(|meta| meta.get("io.modelcontextprotocol/protocolVersion"))
        .and_then(Value::as_str)
    else {
        return modern_error(state, id, -32602, "_meta protocolVersion is required");
    };
    if !meta
        .and_then(|meta| meta.get("io.modelcontextprotocol/clientCapabilities"))
        .is_some_and(Value::is_object)
    {
        return modern_error(state, id, -32602, "_meta clientCapabilities is required");
    }
    if meta_version != header_version {
        return modern_error(
            state,
            id,
            -32020,
            "MCP-Protocol-Version does not match _meta protocolVersion",
        );
    }
    let discovering = method == "server/discover";
    let version_exempt = discovering && state.discover_posture == McpDiscoverPosture::AlwaysAnswers;
    if !version_exempt && !state.supports(meta_version) {
        return modern_error(state, id, -32022, "Unsupported protocol version");
    }

    match method {
        "server/discover" => framed(
            state,
            id,
            with_server_identity(cacheable(json!({
                "supportedVersions": state.supported_versions.clone(),
                "capabilities": { "tools": {} },
                "instructions": "mock server",
            }))),
        ),
        METHOD_TOOLS_LIST => {
            let tools = state
                .tools
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();
            let listing: Vec<Value> = tools.iter().map(McpTestTool::listing).collect();
            framed(
                state,
                id,
                with_server_identity(cacheable(json!({ "tools": listing }))),
            )
        }
        METHOD_TOOLS_CALL => {
            let tools = state
                .tools
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default();
            let Some(tool) = tool_name
                .as_deref()
                .and_then(|name| tools.iter().find(|tool| tool.name == name))
            else {
                return rpc_error(id, -32602, "unknown tool");
            };
            let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
            if let Err(message) = verify_mirrored_params(headers, tool, &arguments) {
                return modern_error(state, id, -32020, &message);
            }
            match tool.behaviour.clone() {
                McpToolBehaviour::Text(text) => {
                    framed(state, id, with_server_identity(tool_result(text, false)))
                }
                McpToolBehaviour::ToolError(text) => {
                    framed(state, id, with_server_identity(tool_result(text, true)))
                }
                McpToolBehaviour::Oversized { bytes } => framed(
                    state,
                    id,
                    with_server_identity(tool_result("x".repeat(bytes), false)),
                ),
                McpToolBehaviour::Slow { delay, text } => {
                    tokio::time::sleep(delay).await;
                    framed(state, id, with_server_identity(tool_result(text, false)))
                }
                McpToolBehaviour::Unauthorized => unauthorized(state),
                McpToolBehaviour::InputRequired => framed(state, id, input_required_result()),
                McpToolBehaviour::UnrecognisedResultType(label) => {
                    framed(state, id, json!({ "resultType": label, "content": [] }))
                }
            }
        }
        _ => modern_method_not_found(id),
    }
}

fn verify_mirrored_params(
    headers: &HeaderMap,
    tool: &McpTestTool,
    arguments: &Value,
) -> Result<(), String> {
    let mut expected: Vec<(String, String)> = Vec::new();
    if let Some(properties) = tool
        .input_schema
        .get("properties")
        .and_then(Value::as_object)
    {
        for (name, schema) in properties {
            let Some(suffix) = schema.get("x-mcp-header").and_then(Value::as_str) else {
                continue;
            };
            let Some(value) = arguments.get(name) else {
                continue;
            };
            let rendered = match value {
                Value::String(text) => text.clone(),
                Value::Bool(flag) => if *flag { "true" } else { "false" }.to_string(),
                Value::Number(number) => match number.as_i64() {
                    Some(integer) => integer.to_string(),
                    None => continue,
                },
                _ => continue,
            };
            expected.push((
                format!("mcp-param-{}", suffix.to_ascii_lowercase()),
                rendered,
            ));
        }
    }
    for (header, value) in &expected {
        let Some(presented) =
            header_value(headers, header).and_then(|raw| decode_header_value(&raw))
        else {
            return Err(format!("{header} header is required"));
        };
        if &presented != value {
            return Err(format!("{header} does not match the body value"));
        }
    }
    let received = mirrored_param_headers(headers);
    for (header, _) in &received {
        if !expected.iter().any(|(name, _)| name == header) {
            return Err(format!("{header} is not an annotated parameter"));
        }
    }
    Ok(())
}
