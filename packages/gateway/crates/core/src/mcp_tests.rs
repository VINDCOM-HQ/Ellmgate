use super::*;

fn server_with_secrets() -> ResolvedMcpServer {
    let mut headers = HashMap::new();
    headers.insert(
        "Authorization".to_string(),
        "Bearer secret-value-123".to_string(),
    );
    let mut env = HashMap::new();
    env.insert("API_KEY".to_string(), "sk-live-abc".to_string());
    ResolvedMcpServer {
        name: "example".to_string(),
        server_type: "remote".to_string(),
        url: Some("https://mcp.example.com".to_string()),
        slug: Some("example".to_string()),
        mcp_server_id: Some("11111111-1111-4111-8111-111111111111".to_string()),
        credential_mode: Some("tenant_shared".to_string()),
        command: Vec::new(),
        args: Vec::new(),
        env,
        headers,
        ..ResolvedMcpServer::default()
    }
}

#[test]
fn debug_output_redacts_argv_values_but_keeps_executable() {
    let mut server = server_with_secrets();
    server.command = vec!["npx".to_string(), "--api-key=sk-live-in-argv".to_string()];
    server.args = vec!["--token=tok-secret".to_string()];
    let rendered = format!("{server:?}");
    assert!(!rendered.contains("sk-live-in-argv"));
    assert!(!rendered.contains("tok-secret"));
    assert!(rendered.contains("npx"));
}

#[test]
fn debug_output_never_contains_header_secret_value() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(!debug_string.contains("secret-value-123"));
}

#[test]
fn debug_output_never_contains_env_secret_value() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(!debug_string.contains("sk-live-abc"));
}

#[test]
fn debug_output_still_names_header_key() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(debug_string.contains("Authorization"));
}

#[test]
fn debug_output_still_names_env_key() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(debug_string.contains("API_KEY"));
}

#[test]
fn debug_output_still_shows_url_name_and_server_type() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(debug_string.contains("example"));
    assert!(debug_string.contains("remote"));
    assert!(debug_string.contains("https://mcp.example.com"));
}

#[test]
fn debug_output_never_contains_a_credential_bearing_header_after_new_fields() {
    let server = server_with_secrets();
    let debug_string = format!("{server:?}");
    assert!(!debug_string.contains("Bearer secret-value-123"));
    assert!(debug_string.contains("credential_mode"));
}

fn resolved_from(value: serde_json::Value) -> ResolvedMcpServer {
    serde_json::from_value(value).expect("a resolved server parses")
}

fn older_console_payload() -> serde_json::Value {
    serde_json::json!({
        "name": "jira",
        "type": "remote",
        "url": "https://mcp.example.test/jira",
        "slug": "jira",
        "mcpServerId": "11111111-1111-4111-8111-111111111111",
        "credentialMode": "none",
        "command": [],
        "args": [],
        "env": {},
        "headers": {}
    })
}

#[test]
fn an_older_console_without_call_settings_still_parses_to_the_stored_defaults() {
    let server = resolved_from(older_console_payload());
    assert_eq!(server.connect_timeout_ms, 30_000);
    assert_eq!(server.tool_call_timeout_ms, 30_000);
    assert_eq!(server.annotation_trust, McpAnnotationTrust::Untrusted);
    assert!(!server.capture_payloads);
    assert_eq!(server.connect_timeout(), std::time::Duration::from_secs(30));
    assert_eq!(
        server.tool_call_timeout(),
        std::time::Duration::from_secs(30)
    );
}

#[test]
fn the_call_settings_the_console_sends_are_read() {
    let mut payload = older_console_payload();
    payload["connectTimeoutMs"] = serde_json::json!(12_000);
    payload["toolCallTimeoutMs"] = serde_json::json!(45_000);
    payload["annotationTrust"] = serde_json::json!("trusted");
    payload["capturePayloads"] = serde_json::json!(true);
    let server = resolved_from(payload);
    assert_eq!(server.connect_timeout(), std::time::Duration::from_secs(12));
    assert_eq!(
        server.tool_call_timeout(),
        std::time::Duration::from_secs(45)
    );
    assert_eq!(server.annotation_trust, McpAnnotationTrust::Trusted);
    assert!(server.capture_payloads);
}

#[test]
fn an_unrecognised_annotation_trust_is_untrusted() {
    let mut payload = older_console_payload();
    payload["annotationTrust"] = serde_json::json!("TRUSTED");
    assert_eq!(
        resolved_from(payload).annotation_trust,
        McpAnnotationTrust::Untrusted
    );
}

#[test]
fn timeouts_outside_the_supported_range_are_clamped() {
    let mut payload = older_console_payload();
    payload["connectTimeoutMs"] = serde_json::json!(0);
    payload["toolCallTimeoutMs"] = serde_json::json!(9_000_000);
    let server = resolved_from(payload);
    assert_eq!(server.connect_timeout(), std::time::Duration::from_secs(1));
    assert_eq!(
        server.tool_call_timeout(),
        std::time::Duration::from_secs(300)
    );
}

#[test]
fn the_default_server_carries_the_stored_defaults() {
    let server = ResolvedMcpServer::default();
    assert_eq!(server.connect_timeout_ms, MCP_DEFAULT_TIMEOUT_MS);
    assert_eq!(server.tool_call_timeout_ms, MCP_DEFAULT_TIMEOUT_MS);
    assert_eq!(server.annotation_trust, McpAnnotationTrust::Untrusted);
    assert!(!server.capture_payloads);
}

#[test]
fn debug_output_names_the_call_settings() {
    let rendered = format!("{:?}", server_with_secrets());
    assert!(rendered.contains("tool_call_timeout_ms"));
    assert!(rendered.contains("capture_payloads"));
}
