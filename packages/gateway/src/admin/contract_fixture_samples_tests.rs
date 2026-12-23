use std::collections::BTreeMap;

use chrono::{DateTime, TimeZone, Utc};
use ellmgate_gateway_api::sessions::{MessageRole, MessageView};
use ellmgate_gateway_api::share::{DepartmentGrant, ShareGrants};
use gateway_core::admin::*;
use gateway_core::device_heartbeat::{DeviceAuditHeartbeat, HeartbeatDropped, HeartbeatEvaluated};
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalEvent, DeviceRefusalOutcome,
    DeviceRefusalReason,
};
use gateway_core::session_export::{
    SessionExportAudienceUpdate, SessionExportPrincipal, SessionExportRegisterRequest, SharePurpose,
};
use serde_json::{Value, json};
use uuid::Uuid;

use super::contract_fixture_tests::emitted;
use crate::ids::{TenantId, UserId};
use crate::routes::mcp_authorization_discovery::{
    AuthorizationServerPayload, DiscoveryPayload, ProtectedResourcePayload,
};
use crate::routes::mcp_oauth::discovery::MetadataSource;
use crate::routes::mcp_server_purge::{
    PurgeServerCredentialsPayload, UpstreamRevocationOutcome, UpstreamRevocationReport,
};
use crate::routes::observability_admin::ConsoleSessionMessage;
use crate::routes::ollama_connection::{ConnectionReport, ConnectionStatus};
use crate::web::health::{CategoryHealth, HealthReason, HealthStatus, SearchIndexHealth};

const FIRST: &str = "11111111-1111-4111-8111-111111111111";
const SECOND: &str = "22222222-2222-4222-8222-222222222222";
const THIRD: &str = "33333333-3333-4333-8333-333333333333";
const FOURTH: &str = "44444444-4444-4444-8444-444444444444";
const AT: &str = "2026-11-16T09:30:00.000Z";

fn id(text: &str) -> Uuid {
    Uuid::parse_str(text).unwrap_or_else(|error| panic!("{text}: {error}"))
}

fn at() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 16, 9, 30, 0)
        .single()
        .unwrap_or_else(|| panic!("fixture timestamp"))
}

fn names(values: &[&str]) -> Value {
    let owned: Vec<String> = values.iter().map(|value| (*value).to_string()).collect();
    emitted(NamesRequest { names: &owned })
}

pub(super) fn token_hash() -> Value {
    emitted(TokenHashRequest {
        token_hash: &"a".repeat(64),
    })
}

pub(super) fn self_rotate() -> Value {
    emitted(SelfRotateRequest {
        token_hash: &"a".repeat(64),
        overlap_seconds: 300,
    })
}

pub(super) fn principal_resolve() -> Value {
    emitted(PrincipalResolveRequest {
        issuer: "https://login.example.test/".into(),
        tenant_directory_id: SECOND.into(),
        subject: "00u1abc".into(),
        email: Some("ada@example.test".into()),
        display_name: Some("Ada".into()),
        groups: vec!["engineering".into()],
    })
}

pub(super) fn subject_identity() -> Value {
    emitted(SubjectIdentityRequest {
        external_subject_id: "00u1abc",
    })
}

pub(super) fn policy_prompt() -> Value {
    emitted(PolicyEvaluateRequest { prompt: "hello" })
}

pub(super) fn skill_names() -> Value {
    names(&["release-notes"])
}

pub(super) fn plugin_names() -> Value {
    names(&["weather"])
}

pub(super) fn mcp_server_names() -> Value {
    names(&["jira"])
}

pub(super) fn observed_catalogue() -> Value {
    emitted(ObservedMcpCatalogueSubmission {
        observed_by_user_id: id(SECOND),
        protocol_version: Some("2025-06-18".into()),
        server_info: Some(json!({ "name": "jira", "version": "1.2.0" })),
        instructions: None,
        capabilities: None,
        tools: vec![json!({ "name": "search", "inputSchema": { "type": "object" } })],
    })
}

pub(super) fn agent_tool_call() -> Value {
    emitted(AgentToolCallRequest::new(
        "web_search",
        r#"{"query":"ellmgate"}"#,
        "engineering",
        None,
        None,
    ))
}

pub(super) fn agent_task_resolution() -> Value {
    emitted(AgentTaskResolutionRequest {
        arguments: r#"{"description":"Review the diff","prompt":"Check the change","subagent_type":"code-review"}"#,
        persona_name: "engineering",
        provider_id: "openai",
        model_id: "gpt-5",
    })
}

pub(super) fn quota_check() -> Value {
    emitted(QuotaCheckRequest { model_id: "gpt-5" })
}

pub(super) fn usage_record() -> Value {
    let record = UsageRecord {
        tenant_id: TenantId::new(id(SECOND)),
        user_id: UserId::new(id(FIRST)),
        model_id: "gpt-5".into(),
        provider_id: "openai".into(),
        input_tokens: 120,
        output_tokens: 40,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: Some("sn_1".into()),
        request_id: Some(SECOND.into()),
        duration_ms: Some(900),
        client_id: Some("ellmgate-tui".into()),
        client_type: Some("tui".into()),
        usage_source: None,
        persona_name: Some("build".into()),
        occurred_at: at(),
        measurement_source: UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: None,
    };
    emitted(crate::usage_delivery::UsageRecordBody::from(&record))
}

fn reserve(estimated_output_tokens: Option<u64>) -> Value {
    emitted(IntegrationBudgetReserve {
        idempotency_key: id(SECOND),
        provider: "openai".into(),
        model: "gpt-5".into(),
        estimated_input_tokens: Some(1000),
        estimated_output_tokens,
    })
}

pub(super) fn user_reserve() -> Value {
    reserve(Some(500))
}

pub(super) fn key_reserve() -> Value {
    reserve(None)
}

pub(super) fn user_settle() -> Value {
    emitted(IntegrationBudgetSettle {
        reservation_id: id(THIRD),
        input_tokens: Some(980),
        output_tokens: Some(410),
    })
}

pub(super) fn key_settle() -> Value {
    emitted(IntegrationBudgetSettle {
        reservation_id: id(THIRD),
        input_tokens: Some(980),
        output_tokens: Some(410),
    })
}

pub(super) fn session_export_register() -> Value {
    emitted(SessionExportRegisterRequest::new(
        SessionExportPrincipal::new(id(FIRST), Some("ada@example.test"), &[]),
        "Incident review".into(),
        SharePurpose::Colleague,
        None,
        ShareGrants {
            users: vec![id(SECOND)],
            roles: vec![],
            departments: vec![],
        },
    ))
}

pub(super) fn session_export_audience_update() -> Value {
    emitted(SessionExportAudienceUpdate {
        audience: ShareGrants {
            users: vec![id(SECOND)],
            roles: vec![],
            departments: vec![DepartmentGrant {
                id: id(FOURTH),
                include_sub_departments: true,
            }],
        },
    })
}

pub(super) fn session_export_viewer() -> Value {
    emitted(SessionExportPrincipal::new(id(SECOND), None, &[]))
}

pub(super) fn audit_event() -> Value {
    emitted(AuditEvent {
        user_id: UserId::new(id(FIRST)),
        request_id: id(SECOND),
        model_id: "gpt-5".into(),
        provider_id: "openai".into(),
        prompt_tokens: 120,
        completion_tokens: 40,
        outcome: AuditOutcome::Success,
        duration_ms: 900,
        actor_email: None,
        ip_address: None,
        user_agent: None,
        integration_key_id: None,
        auth_method: Some("oidc".into()),
        wire_user_hash: None,
        session_id: Some(THIRD.into()),
        llm_tool_call_count: 0,
        attachment_count: 0,
        attachment_bytes: 0,
        record_metrics: true,
    })
}

pub(super) fn dlp_event() -> Value {
    emitted(DlpEventRecord {
        surface: "chat".into(),
        category: "pii".into(),
        action: "redact".into(),
        match_count: 2,
        actor_id: None,
        integration_key_id: None,
        request_id: Some(id(SECOND)),
        session_id: None,
        matched_kinds: vec![],
    })
}

pub(super) fn canary_trip() -> Value {
    emitted(CanaryTripRecord {
        surface: "assistant_reply".into(),
        action: "alert".into(),
        digests: vec!["3f1c0d6a9b7e4c2d8a5f1e0b9c7d6a4e3f2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d".into()],
        match_count: 1,
        actor_id: None,
        integration_key_id: None,
        request_id: Some(id(SECOND)),
        session_id: None,
    })
}

pub(super) fn request_log() -> Value {
    emitted(RequestLogRecord {
        request_id: id(SECOND),
        trace_id: None,
        provider: "openai".into(),
        model: "gpt-5".into(),
        source_surface: "gateway_chat".into(),
        integration_key_safe_ref: None,
        requester_safe_ref: None,
        outcome: "ok".into(),
        error_class: "none".into(),
        error_code: None,
        latency_ms: Some(900),
        input_tokens: Some(120),
        output_tokens: Some(40),
        total_tokens: Some(160),
        failover_used: None,
    })
}

pub(super) fn trace_spans() -> Value {
    emitted(TraceSpanBatch {
        spans: vec![TraceSpanRecord {
            trace_id: "4bf92f3577b34da6a3ce929d0e0e4736".into(),
            span_id: "00f067aa0ba902b7".into(),
            parent_span_id: None,
            name: "gateway.chat".into(),
            kind: None,
            service_name: None,
            session_id: None,
            user_id: None,
            started_at: at(),
            ended_at: None,
            duration_ms: None,
            status: TraceSpanStatus::Ok,
            attributes: TraceSpanAttributes {
                request_id: id(SECOND),
                outcome: AuditOutcome::Success,
                model: None,
            },
        }],
    })
}

pub(super) fn session_crypto_audit() -> Value {
    emitted(SessionCryptoAuditEvent {
        subject_user_id: UserId::new(id(FIRST)),
        actor_user_id: UserId::new(id(FIRST)),
        request_id: id(SECOND),
        action: SessionCryptoAction::Scan,
        initiated_by: "user".into(),
        operator_email: None,
        ip_address: None,
        user_agent: None,
        reason: None,
        sessions_scanned: 4,
        sessions_affected: 0,
        sessions_purged: 0,
        messages_unavailable: 0,
        folders_scanned: 1,
        folders_affected: 0,
        attachments_unavailable: 0,
        session_ids_sample: vec![],
        session_ids_truncated: false,
    })
}

pub(super) fn tool_approval_audit() -> Value {
    emitted(ToolApprovalAuditEvent {
        approval_id: id(FOURTH),
        request_id: id(SECOND),
        action: "gateway.tool_approval.allowed_once",
        user_id: UserId::new(id(FIRST)),
        session_id: Some(id(THIRD)),
        tool_name: Some("github_create_issue".into()),
        server_name: Some("github".into()),
        auth_method: "oidc",
        integration_key_id: None,
        occurred_at: at(),
        refusal_class: None,
        blocks: None,
        block_limit: None,
    })
}

pub(super) fn session_delete_audit() -> Value {
    emitted(SessionDeleteAuditEvent {
        request_id: id(SECOND),
        action: SESSION_DELETE_ACTION,
        user_id: UserId::new(id(FIRST)),
        sessions_deleted: 1,
        shared_copies_removed: 1,
        scope: SessionDeleteScope::One,
    })
}

pub(super) fn session_download_audit() -> Value {
    emitted(SessionDownloadAuditEvent {
        request_id: id(SECOND),
        action: SESSION_DOWNLOAD_ACTION,
        user_id: UserId::new(id(FIRST)),
        session_id: id(THIRD),
        messages: 4,
        format: SessionDownloadAuditFormat::Markdown,
    })
}

pub(super) fn audit_dropped() -> Value {
    let event = AuditDroppedEvent::summarise(
        id(SECOND),
        vec![AuditDroppedEntry {
            kind: "chat_outcome".into(),
            reason: "outbox_full".into(),
            dropped: 3,
            first_dropped_at: at(),
            last_dropped_at: at(),
        }],
    )
    .unwrap_or_else(|| panic!("a summary needs an entry"));
    emitted(event)
}

pub(super) fn session_retention_audit() -> Value {
    emitted(SessionRetentionAuditEvent {
        request_id: id(SECOND),
        action: SESSION_RETENTION_PURGE_ACTION.into(),
        initiated_by: SESSION_RETENTION_SYSTEM_INITIATOR.into(),
        cutoff: at(),
        retention_days: 30,
        sessions_purged: 1,
        users: vec![SessionRetentionUserCount {
            user_id: UserId::new(id(FIRST)),
            sessions_purged: 1,
        }],
        users_truncated: false,
    })
}

pub(super) fn provisional_audit() -> Value {
    emitted(crate::usage_outbox::dead_letter_audit_event(
        id(THIRD),
        UserId::new(id(FIRST)),
        12,
        "open",
        at(),
    ))
}

pub(super) fn web_access_events() -> Value {
    let events = [WebAccessEvent {
        occurred_at: AT.into(),
        user_subject: FIRST.into(),
        kind: WebAccessEventKind::Search,
        outcome: WebAccessOutcome::Allowed,
        host: None,
        query: Some("ellmgate".into()),
        category: Some("general".into()),
        result_count: Some(5),
        withheld_count: None,
        detail: None,
        category_id: None,
        client_reported: false,
    }];
    emitted(EventBatch { events: &events })
}

pub(super) fn device_refusals() -> Value {
    let events = [DeviceRefusalEvent {
        user_id: id("a1b2c3d4-0000-4000-8000-00000000a001"),
        reason: DeviceRefusalReason::NoDevice,
        enrollment_id: None,
        user_key_id: None,
        occurred_at: "2027-01-15T08:00:00.000Z".into(),
        outcome: DeviceRefusalOutcome::WouldRefuse,
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Enterprise,
            client_id: "ellmgate-tui".into(),
        }),
        count: 1,
        last_occurred_at: None,
    }];
    emitted(EventBatch { events: &events })
}

pub(super) fn device_heartbeat() -> Value {
    emitted(DeviceAuditHeartbeat {
        instance_id: "gw:gateway-7f9c:0a1b2c3d4e5f".into(),
        gateway_version: "0.1.0".into(),
        reporting_version: 2,
        window_start: "2027-01-15T08:00:00.000Z".into(),
        window_end: "2027-01-15T08:10:00.000Z".into(),
        evaluated: HeartbeatEvaluated {
            enforce: 0,
            report: 1520,
        },
        refused: 3,
        would_refuse: 41,
        dropped: HeartbeatDropped {
            queue_full: 0,
            window_cap: 0,
            delivery_failed: 2,
        },
        dropped_requests: 7,
    })
}

pub(super) fn console_session_messages() -> Value {
    let view = MessageView {
        persona_name: None,
        id: id(FOURTH),
        parent_id: None,
        role: MessageRole::User,
        content: "Hello".into(),
        model_id: None,
        provider_id: None,
        tokens_prompt: 0,
        tokens_completion: 0,
        created_at: at(),
        sealed_content_unavailable: false,
        attachments: vec![],
        tool_events: vec![],
    };
    emitted(crate::routes::observability_admin::MessagePage {
        data: vec![ConsoleSessionMessage::from(view)],
        next_cursor: None,
    })
}

pub(super) fn credential_purge() -> Value {
    let server =
        crate::mcp_credentials::McpServerId::parse(FIRST).unwrap_or_else(|_| panic!("server id"));
    emitted(DataEnvelope {
        data: PurgeServerCredentialsPayload {
            mcp_server_id: server,
            credentials_purged: 2,
            principals_affected: 2,
            upstream_revocation: UpstreamRevocationReport {
                outcome: UpstreamRevocationOutcome::Succeeded,
                reason: None,
                tokens_revoked: 2,
                tokens_failed: 0,
            },
        },
    })
}

pub(super) fn authorization_discovery() -> Value {
    let resource = "https://mcp.example.com/mcp";
    let issuer = "https://auth.example.com";
    emitted(DataEnvelope {
        data: DiscoveryPayload {
            protected_resource: ProtectedResourcePayload {
                resource: resource.into(),
                authorization_servers: vec![issuer.into()],
                scopes_supported: vec!["read".into()],
                metadata_url: "https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
                    .into(),
                pointer_rejected: false,
                document: json!({
                    "resource": resource,
                    "authorization_servers": [issuer],
                    "scopes_supported": ["read"]
                }),
            },
            authorization_server: AuthorizationServerPayload {
                issuer: issuer.into(),
                authorization_endpoint: format!("{issuer}/authorize"),
                token_endpoint: format!("{issuer}/token"),
                revocation_endpoint: None,
                registration_endpoint: Some(format!("{issuer}/register")),
                service_documentation: None,
                jwks_uri: None,
                scopes_supported: vec!["read".into()],
                code_challenge_methods_supported: vec!["S256".into()],
                issuer_parameter_supported: true,
                cimd_supported: false,
                id_jag_profile_supported: false,
                metadata_source: MetadataSource::OauthAuthorizationServer,
                metadata_url: format!("{issuer}/.well-known/oauth-authorization-server"),
                document: json!({
                    "issuer": issuer,
                    "authorization_endpoint": format!("{issuer}/authorize"),
                    "token_endpoint": format!("{issuer}/token"),
                    "registration_endpoint": format!("{issuer}/register"),
                    "code_challenge_methods_supported": ["S256"],
                    "authorization_response_iss_parameter_supported": true
                }),
            },
        },
    })
}

pub(super) fn ollama_connection_check() -> Value {
    emitted(DataEnvelope {
        data: ConnectionReport {
            status: ConnectionStatus::Reachable,
        },
    })
}

pub(super) fn web_search_health() -> Value {
    let categories = BTreeMap::from([(
        "general".to_string(),
        CategoryHealth {
            enabled: vec!["bing".into()],
            recently_unresponsive: vec!["bing".into()],
        },
    )]);
    emitted(DataEnvelope {
        data: SearchIndexHealth {
            status: HealthStatus::Degraded,
            checked_at: AT.into(),
            categories,
            reason: Some(HealthReason::SomeEnginesFailing),
        },
    })
}

pub(super) fn mcp_tool_calls() -> Value {
    use gateway_core::mcp_tool_call_capture::{
        McpCallOutcome, McpCallSurface, McpToolCallBatch, McpToolCallCapture,
    };
    let calls = [McpToolCallCapture {
        occurred_at: "2026-11-28T09:30:00.000Z".into(),
        mcp_server_id: "11111111-1111-4111-8111-111111111111".into(),
        tool_name: "search".into(),
        wire_name: "jira_search".into(),
        surface: McpCallSurface::Engine,
        user_id: "22222222-2222-4222-8222-222222222222".into(),
        integration_key_id: None,
        request_id: Some("01936f3e-8a4b-7c2d-9e1f-0a1b2c3d4e5f".into()),
        session_id: None,
        outcome: McpCallOutcome::Completed,
        is_error: false,
        duration_ms: 120,
        payloads_withheld: false,
        arguments: Some("{\"q\":\"[REDACTED]\"}".into()),
        result: Some("one result".into()),
        arguments_truncated: false,
        result_truncated: false,
    }];
    emitted(McpToolCallBatch { calls: &calls })
}
