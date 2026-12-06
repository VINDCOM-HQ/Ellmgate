use super::*;

pub(super) fn header_value(headers: &HeaderMap, name: header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

pub(super) fn record(
    state: &McpGatewayState,
    method: &str,
    path: String,
    query: Option<String>,
    headers: &HeaderMap,
    body: Option<Value>,
) {
    if let Ok(mut guard) = state.requests.lock() {
        guard.push(RecordedGatewayRequest {
            method: method.to_string(),
            path,
            query,
            body,
            authorization: header_value(headers, header::AUTHORIZATION),
            accept: header_value(headers, header::ACCEPT),
            content_type: header_value(headers, header::CONTENT_TYPE),
            if_none_match: header_value(headers, header::IF_NONE_MATCH),
            idempotency_key: header_value(
                headers,
                header::HeaderName::from_static("idempotency-key"),
            ),
        });
    }
}

pub(super) fn refused(status: StatusCode, error_code: Option<&str>, message: &str) -> Response {
    let body = json!({ "error": message, "message": message, "detail": HOSTILE_GATEWAY_PROSE });
    let mut response = (status, axum::Json(body)).into_response();
    if let Some(code) = error_code
        && let Ok(value) = axum::http::HeaderValue::from_str(code)
    {
        response.headers_mut().insert(ERROR_CODE_HEADER, value);
    }
    response
}

pub(super) fn json_body(status: StatusCode, value: Value, etag: Option<&str>) -> Response {
    let mut response = (status, axum::Json(json!({ "data": value }))).into_response();
    if let Some(etag) = etag
        && let Ok(value) = axum::http::HeaderValue::from_str(etag)
    {
        response.headers_mut().insert(header::ETAG, value);
    }
    response
}

pub(super) fn bearer_refused(config: &McpGatewayTestServerConfig, headers: &HeaderMap) -> bool {
    let Some(expected) = config.required_bearer.as_deref() else {
        return false;
    };
    header_value(headers, header::AUTHORIZATION).as_deref() != Some(&format!("Bearer {expected}"))
}

pub(super) fn snapshot(state: &McpGatewayState) -> McpGatewayTestServerConfig {
    state
        .config
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

pub(super) async fn handle_inventory(
    State(state): State<Arc<McpGatewayState>>,
    Query(query): Query<Map<String, Value>>,
    headers: HeaderMap,
) -> Response {
    let rendered = if query.is_empty() {
        None
    } else {
        Some(
            query
                .iter()
                .map(|(key, value)| format!("{key}={value}"))
                .collect::<Vec<String>>()
                .join("&"),
        )
    };
    record(
        &state,
        "GET",
        INVENTORY_PATH.to_string(),
        rendered,
        &headers,
        None,
    );
    let config = snapshot(&state);
    if bearer_refused(&config, &headers) {
        return refused(
            StatusCode::UNAUTHORIZED,
            None,
            "the gateway session is not valid",
        );
    }
    match config.inventory_behaviour {
        InventoryBehaviour::Serve => json_body(
            StatusCode::OK,
            config.inventory.to_json(),
            config.etag.as_deref(),
        ),
        InventoryBehaviour::Unmodified => StatusCode::NOT_MODIFIED.into_response(),
        InventoryBehaviour::Refuse(refusal) => refused(
            refusal.status(),
            refusal.error_code(),
            "the inventory was refused",
        ),
        InventoryBehaviour::Slow(delay) => {
            tokio::time::sleep(delay).await;
            json_body(
                StatusCode::OK,
                config.inventory.to_json(),
                config.etag.as_deref(),
            )
        }
        InventoryBehaviour::Malformed(body) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response(),
    }
}

pub(super) async fn handle_call(
    State(state): State<Arc<McpGatewayState>>,
    Path(server): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let parsed = serde_json::from_slice::<Value>(&body).ok();
    record(
        &state,
        "POST",
        server_path(&server, TOOL_CALLS_SEGMENT),
        None,
        &headers,
        parsed.clone(),
    );
    let config = snapshot(&state);
    if bearer_refused(&config, &headers) {
        return refused(
            StatusCode::UNAUTHORIZED,
            None,
            "the gateway session is not valid",
        );
    }
    let requested_tool = parsed
        .as_ref()
        .and_then(|value| value.get("tool"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    match config.call_behaviour {
        CallBehaviour::Answer {
            result,
            is_error,
            generation_stale,
        } => json_body(
            StatusCode::OK,
            call_payload(
                &requested_tool,
                &config.inventory,
                &result,
                is_error,
                generation_stale,
            ),
            None,
        ),
        CallBehaviour::Refuse(refusal) => refused(
            refusal.status(),
            refusal.error_code(),
            "the call was refused",
        ),
        CallBehaviour::Slow { delay, result } => {
            tokio::time::sleep(delay).await;
            json_body(
                StatusCode::OK,
                call_payload(&requested_tool, &config.inventory, &result, false, false),
                None,
            )
        }
        CallBehaviour::Malformed(body) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response(),
    }
}

pub(super) fn call_payload(
    wire_name: &str,
    inventory: &GovernedInventory,
    result: &str,
    is_error: bool,
    generation_stale: bool,
) -> Value {
    let matched = inventory
        .tools
        .iter()
        .find(|tool| tool.wire_name == wire_name);
    let policy_name = matched
        .map(|tool| tool.policy_name.clone())
        .unwrap_or_default();
    let generation = matched
        .and_then(|tool| {
            inventory
                .servers
                .iter()
                .find(|server| server.server_name == tool.server_name)
        })
        .map(|server| server.generation.clone())
        .unwrap_or_else(|| inventory.generation.clone());
    json!({
        "tool": wire_name,
        "policyName": policy_name,
        "result": result,
        "isError": is_error,
        "generation": generation,
        "generationStale": generation_stale,
        "gate": "not_required",
    })
}

pub(super) async fn handle_authorization(
    State(state): State<Arc<McpGatewayState>>,
    Path(server): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let parsed = serde_json::from_slice::<Value>(&body).ok();
    record(
        &state,
        "POST",
        server_path(&server, AUTHORIZATIONS_SEGMENT),
        None,
        &headers,
        parsed,
    );
    let config = snapshot(&state);
    if bearer_refused(&config, &headers) {
        return refused(
            StatusCode::UNAUTHORIZED,
            None,
            "the gateway session is not valid",
        );
    }
    match config.authorization_behaviour {
        AuthorizationBehaviour::Launch {
            launch_url,
            expires_in_ms,
        } => {
            let expires_at = crate::clock::iso8601_millis(
                crate::clock::now_ms().saturating_add_signed(expires_in_ms),
            );
            json_body(
                StatusCode::CREATED,
                json!({
                    "authorizationId": "0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d",
                    "server": server,
                    "launchUrl": launch_url,
                    "expiresAt": expires_at,
                }),
                None,
            )
        }
        AuthorizationBehaviour::Refuse(refusal) => refused(
            refusal.status(),
            refusal.error_code(),
            "authorisation was refused",
        ),
        AuthorizationBehaviour::Slow(delay) => {
            tokio::time::sleep(delay).await;
            StatusCode::NO_CONTENT.into_response()
        }
        AuthorizationBehaviour::Body(body) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response(),
    }
}

fn stored_credential() -> Value {
    json!({
        "mcpServerId": STORED_MCP_SERVER_ID,
        "purpose": "mcp_access",
        "audience": "https://mcp.example.com/mcp",
        "issuer": null,
        "audienceBinding": "gateway_only",
        "state": "active",
        "tokenType": "bearer",
        "scope": null,
        "accessTokenExpiresAt": null,
        "refreshable": false,
        "rotationGeneration": 0,
        "connectedAt": "2026-10-01T00:00:00Z",
        "updatedAt": "2026-10-01T00:00:00Z",
        "revokedAt": null
    })
}

fn connections_listing(stored: u64) -> Value {
    Value::Array((0..stored).map(|_| stored_credential()).collect())
}

pub(super) async fn handle_connections(
    State(state): State<Arc<McpGatewayState>>,
    headers: HeaderMap,
) -> Response {
    record(
        &state,
        "GET",
        CREDENTIALS_PATH.to_string(),
        None,
        &headers,
        None,
    );
    let config = snapshot(&state);
    if bearer_refused(&config, &headers) {
        return refused(
            StatusCode::UNAUTHORIZED,
            None,
            "the gateway session is not valid",
        );
    }
    match config.revocation_behaviour {
        RevocationBehaviour::Revoked => json_body(StatusCode::OK, connections_listing(1), None),
        RevocationBehaviour::RevokedCount(count) => {
            json_body(StatusCode::OK, connections_listing(count), None)
        }
        RevocationBehaviour::Refuse(status) => refused(status, None, "the revocation was refused"),
        RevocationBehaviour::Slow(delay) => {
            tokio::time::sleep(delay).await;
            json_body(StatusCode::OK, connections_listing(1), None)
        }
        RevocationBehaviour::Body(body) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response(),
    }
}

pub(super) async fn handle_revocation(
    State(state): State<Arc<McpGatewayState>>,
    Path(server): Path<String>,
    headers: HeaderMap,
) -> Response {
    record(
        &state,
        "DELETE",
        server_path(&server, CREDENTIAL_SEGMENT),
        None,
        &headers,
        None,
    );
    let config = snapshot(&state);
    if bearer_refused(&config, &headers) {
        return refused(
            StatusCode::UNAUTHORIZED,
            None,
            "the gateway session is not valid",
        );
    }
    match config.revocation_behaviour {
        RevocationBehaviour::Refuse(status) => refused(status, None, "the revocation was refused"),
        _ => StatusCode::NO_CONTENT.into_response(),
    }
}
