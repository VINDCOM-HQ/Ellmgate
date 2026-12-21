use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthRequirement {
    pub server_name: String,
    pub credential_mode: Option<ellmgate_engine_api::mcp::McpCredentialMode>,
    pub reason: ellmgate_engine_api::mcp::McpUnavailableReason,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DispatchFailure {
    PolicyStale { age_ms: u64, max_age_seconds: u64 },
    UnknownTool { wire_name: String },
    DefinitionDrift { wire_name: String },
    GateRequired { wire_name: String },
    AuthRequired(AuthRequirement),
    Denied,
    UpstreamError { retryable: bool },
    Unavailable,
}

impl DispatchFailure {
    pub fn safe_code(&self) -> &'static str {
        match self {
            DispatchFailure::PolicyStale { .. } => CODE_POLICY_STALE,
            DispatchFailure::UnknownTool { .. } => CODE_TOOL_UNKNOWN,
            DispatchFailure::DefinitionDrift { .. } => CODE_DEFINITION_DRIFT,
            DispatchFailure::GateRequired { .. } => CODE_GATE_REQUIRED,
            DispatchFailure::AuthRequired(_) => CODE_AUTH_REQUIRED,
            DispatchFailure::Denied => CODE_TOOL_DENIED,
            DispatchFailure::UpstreamError { .. } => CODE_UPSTREAM_ERROR,
            DispatchFailure::Unavailable => CODE_UNAVAILABLE,
        }
    }

    pub fn model_message(&self) -> &'static str {
        match self {
            DispatchFailure::PolicyStale { .. } => POLICY_STALE_MESSAGE,
            DispatchFailure::UnknownTool { .. } => UNKNOWN_TOOL_MESSAGE,
            DispatchFailure::DefinitionDrift { .. } => DRIFT_MESSAGE,
            DispatchFailure::GateRequired { .. } => GATE_REQUIRED_MESSAGE,
            DispatchFailure::AuthRequired(_) => AUTH_REQUIRED_MESSAGE,
            DispatchFailure::Denied => DENIED_MESSAGE,
            DispatchFailure::UpstreamError { .. } => UPSTREAM_MESSAGE,
            DispatchFailure::Unavailable => UNAVAILABLE_MESSAGE,
        }
    }
}

impl std::fmt::Display for DispatchFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.model_message())
    }
}

impl std::error::Error for DispatchFailure {}

#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireCallPayload {
    #[serde(default)]
    pub(super) tool: String,
    #[serde(default)]
    pub(super) result: String,
    #[serde(default)]
    pub(super) is_error: bool,
    #[serde(default)]
    pub(super) generation_stale: bool,
}

pub(super) fn failure_from_response(
    status: StatusCode,
    error_code: Option<&str>,
    wire_name: &str,
) -> DispatchFailure {
    let auth_required = || {
        DispatchFailure::AuthRequired(AuthRequirement {
            server_name: String::new(),
            credential_mode: None,
            reason: ellmgate_engine_api::mcp::McpUnavailableReason::UserAuthorizationRequired,
        })
    };
    match error_code {
        Some(CODE_AUTH_REQUIRED) => auth_required(),
        Some(CODE_DEFINITION_DRIFT) => DispatchFailure::DefinitionDrift {
            wire_name: wire_name.to_string(),
        },
        Some(CODE_GATE_REQUIRED) => DispatchFailure::GateRequired {
            wire_name: wire_name.to_string(),
        },
        Some(CODE_TOOL_DENIED) => DispatchFailure::Denied,
        Some(CODE_SERVER_UNAVAILABLE) => DispatchFailure::Unavailable,
        _ => match status {
            StatusCode::UNAUTHORIZED => auth_required(),
            StatusCode::FORBIDDEN => DispatchFailure::Denied,
            StatusCode::TOO_MANY_REQUESTS => DispatchFailure::UpstreamError { retryable: true },
            other if other.is_server_error() => DispatchFailure::Unavailable,
            _ => DispatchFailure::UpstreamError { retryable: false },
        },
    }
}

pub(super) fn with_auth_context(
    failure: DispatchFailure,
    inventory: &Inventory,
    tool: &ToolEntry,
) -> DispatchFailure {
    let DispatchFailure::AuthRequired(mut requirement) = failure else {
        return failure;
    };
    requirement.server_name = tool.server_name.clone();
    if let Some(pending) = inventory.pending_for(&tool.server_name) {
        requirement.credential_mode = Some(pending.credential_mode);
        requirement.reason = pending.reason;
    }
    DispatchFailure::AuthRequired(requirement)
}

pub(super) fn call_body(
    tool: &ToolEntry,
    wire_name: &str,
    args: &Value,
    generation: &str,
    persona: Option<&str>,
) -> ellmgate_gateway_api::mcp::McpToolCallRequest {
    ellmgate_gateway_api::mcp::McpToolCallRequest {
        tool: wire_name.to_string(),
        arguments: serde_json::to_string(args).unwrap_or_else(|_| String::from("{}")),
        generation: Some(generation.to_string()),
        gate: Some(tool.attestation().to_string()),
        persona: persona.map(str::to_string),
    }
}

pub(crate) fn tool_calls_url(base_url: &str, server_name: &str) -> String {
    format!(
        "{base_url}/api/v1/mcp-servers/{}/tool-calls",
        crate::mcp_revocation::encode_path_segment(server_name)
    )
}

pub async fn mcp_dispatch(
    client: &reqwest::Client,
    endpoint: Option<&crate::gateway::Endpoint>,
    inventory: &Inventory,
    wire_name: &str,
    args: &Value,
) -> Result<ToolResult, DispatchFailure> {
    inventory.freshness()?;
    let Some(tool) = inventory.tool(wire_name) else {
        return Err(DispatchFailure::UnknownTool {
            wire_name: wire_name.to_string(),
        });
    };
    let Some(endpoint) = endpoint else {
        return Err(DispatchFailure::Unavailable);
    };
    let body = call_body(
        tool,
        wire_name,
        args,
        &inventory.generation_for(&tool.server_name),
        inventory.persona(),
    );
    let url = tool_calls_url(&endpoint.base_url, &tool.server_name);
    let Some(idempotency_key) = crate::house_headers::request_id() else {
        return Err(DispatchFailure::Unavailable);
    };
    let request =
        crate::gateway_device::request(client, reqwest::Method::POST, &url, &endpoint.token)
            .map_err(|_| DispatchFailure::Unavailable)?;
    let Ok(response) = request
        .header(header::CONTENT_TYPE, "application/json")
        .header(IDEMPOTENCY_KEY_HEADER, idempotency_key)
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_millis(DISPATCH_TIMEOUT_MS))
        .body(serde_json::to_vec(&body).unwrap_or_default())
        .send()
        .await
    else {
        return Err(DispatchFailure::Unavailable);
    };
    let status = response.status();
    let error_code = response
        .headers()
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if !status.is_success() {
        crate::gateway_device::observe(status.as_u16(), response.headers());
        let failure = failure_from_response(status, error_code.as_deref(), wire_name);
        return Err(with_auth_context(failure, inventory, tool));
    }
    let Ok(bytes) = response.bytes().await else {
        return Err(DispatchFailure::Unavailable);
    };
    let Ok(ellmgate_gateway_api::common::Data { data: payload }) =
        serde_json::from_slice::<ellmgate_gateway_api::common::Data<WireCallPayload>>(&bytes)
    else {
        return Err(DispatchFailure::UpstreamError { retryable: false });
    };
    if payload.generation_stale {
        invalidate();
    }
    Ok(map_call_payload(wire_name, payload))
}

pub(super) fn map_call_payload(wire_name: &str, payload: WireCallPayload) -> ToolResult {
    let title = if payload.tool.is_empty() {
        wire_name.to_string()
    } else {
        payload.tool
    };
    ToolResult {
        title,
        output: payload.result,
        metadata: Some(crate::tools::ToolMetadata::Mcp(
            ellmgate_engine_api::tool_metadata::McpCallMetadata {
                is_error: payload.is_error,
                inventory_stale: payload.generation_stale,
            },
        )),
    }
}
