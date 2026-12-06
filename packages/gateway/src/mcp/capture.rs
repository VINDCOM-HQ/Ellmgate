use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use gateway_core::content_dlp::{
    ContentScanner, DLP_SURFACE_MCP_CALL, DLP_SURFACE_TOOL_RESULT, DlpScanContext,
};
use gateway_core::mcp_tool_call_capture::{
    MCP_CAPTURE_PAYLOAD_MAX_BYTES, McpCallOutcome, McpCallSurface, McpToolCallCapture, cap_payload,
};
use tracing::warn;
use uuid::Uuid;

use super::{McpCaptureTarget, McpToolCallOutcome, McpToolError};
use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::ratelimit::RateLimiter;

#[derive(Clone)]
pub enum CaptureScanner {
    Installed(Arc<dyn ContentScanner>),
    Absent,
    Unreadable,
}

impl CaptureScanner {
    #[must_use]
    pub fn from_resolved(scanner: Option<Arc<dyn ContentScanner>>) -> Self {
        scanner.map_or(Self::Absent, Self::Installed)
    }

    pub async fn resolve(
        admin: &Arc<dyn AdminClient>,
        rate_limiter: &RateLimiter,
        auth: &AuthContext,
    ) -> Self {
        match crate::routes::chat::resolve_content_scanner(admin, rate_limiter, auth).await {
            Ok(scanner) => Self::from_resolved(scanner),
            Err(_) => Self::Unreadable,
        }
    }
}

pub struct McpCallObservation {
    pub target: McpCaptureTarget,
    pub surface: McpCallSurface,
    pub started_at: DateTime<Utc>,
    pub duration: Duration,
    pub arguments: String,
    pub arguments_redacted: bool,
    pub outcome: Result<McpToolCallOutcome, McpToolError>,
    pub request_id: Option<String>,
    pub session_id: Option<Uuid>,
}

struct RedactedPayloads {
    arguments: String,
    result: Option<String>,
}

fn valid_uuid(raw: Option<&str>) -> Option<String> {
    raw.and_then(|value| Uuid::parse_str(value).ok())
        .map(|id| id.to_string())
}

const fn outcome_of(outcome: &Result<McpToolCallOutcome, McpToolError>) -> McpCallOutcome {
    match outcome {
        Ok(_) => McpCallOutcome::Completed,
        Err(McpToolError::Timeout) => McpCallOutcome::TimedOut,
        Err(_) => McpCallOutcome::Failed,
    }
}

fn scan_context(surface: &'static str, observation: &McpCallObservation) -> DlpScanContext {
    let context = DlpScanContext::surface(surface).unrecorded();
    let context = match observation
        .request_id
        .as_deref()
        .and_then(|raw| Uuid::parse_str(raw).ok())
    {
        Some(request) => context.with_request(request),
        None => context,
    };
    match observation.session_id {
        Some(session) => context.with_session(session),
        None => context,
    }
}

async fn redact(
    scanner: &dyn ContentScanner,
    auth: &AuthContext,
    surface: &'static str,
    observation: &McpCallObservation,
    text: &str,
) -> Option<String> {
    scanner
        .process(auth, &scan_context(surface, observation), text)
        .await
        .ok()
        .map(|outcome| outcome.text)
}

async fn redacted_payloads(
    scanner: &CaptureScanner,
    auth: &AuthContext,
    observation: &McpCallObservation,
) -> Option<RedactedPayloads> {
    let CaptureScanner::Installed(scanner) = scanner else {
        return None;
    };
    let arguments = if observation.arguments_redacted {
        observation.arguments.clone()
    } else {
        redact(
            scanner.as_ref(),
            auth,
            DLP_SURFACE_MCP_CALL,
            observation,
            &observation.arguments,
        )
        .await?
    };
    let result = match &observation.outcome {
        Ok(outcome) => Some(
            redact(
                scanner.as_ref(),
                auth,
                DLP_SURFACE_TOOL_RESULT,
                observation,
                &outcome.text,
            )
            .await?,
        ),
        Err(_) => None,
    };
    Some(RedactedPayloads { arguments, result })
}

fn metadata_only(
    auth: &AuthContext,
    mcp_server_id: String,
    observation: &McpCallObservation,
) -> McpToolCallCapture {
    McpToolCallCapture {
        occurred_at: observation
            .started_at
            .to_rfc3339_opts(SecondsFormat::Millis, true),
        mcp_server_id,
        tool_name: observation.target.tool_name.clone(),
        wire_name: observation.target.wire_name.clone(),
        surface: observation.surface,
        user_id: auth.user().to_string(),
        integration_key_id: auth.integration_key_id().map(|key| key.to_string()),
        request_id: valid_uuid(observation.request_id.as_deref()),
        session_id: observation.session_id.map(|session| session.to_string()),
        outcome: outcome_of(&observation.outcome),
        is_error: observation
            .outcome
            .as_ref()
            .is_ok_and(|outcome| outcome.is_error),
        duration_ms: u64::try_from(observation.duration.as_millis()).unwrap_or(u64::MAX),
        payloads_withheld: true,
        arguments: None,
        result: None,
        arguments_truncated: false,
        result_truncated: false,
    }
}

pub async fn build_capture(
    auth: &AuthContext,
    scanner: &CaptureScanner,
    observation: McpCallObservation,
) -> Option<McpToolCallCapture> {
    let mcp_server_id = valid_uuid(Some(observation.target.mcp_server_id.as_str()))?;
    let metadata = metadata_only(auth, mcp_server_id, &observation);
    let Some(payloads) = redacted_payloads(scanner, auth, &observation).await else {
        return Some(metadata.withholding_payloads());
    };
    let arguments = cap_payload(&payloads.arguments, MCP_CAPTURE_PAYLOAD_MAX_BYTES);
    let result = payloads
        .result
        .map(|text| cap_payload(&text, MCP_CAPTURE_PAYLOAD_MAX_BYTES));
    Some(McpToolCallCapture {
        payloads_withheld: false,
        arguments_truncated: arguments.truncated,
        result_truncated: result.as_ref().is_some_and(|capped| capped.truncated),
        arguments: Some(arguments.text),
        result: result.map(|capped| capped.text),
        ..metadata
    })
}

pub async fn record_capture(
    admin: &dyn AdminClient,
    auth: &AuthContext,
    scanner: &CaptureScanner,
    observation: McpCallObservation,
) {
    let Some(capture) = build_capture(auth, scanner, observation).await else {
        return;
    };
    if let Err(error) = admin
        .post_mcp_tool_calls(auth.tenant(), std::slice::from_ref(&capture))
        .await
    {
        warn!(
            error = %error,
            tool = %capture.wire_name,
            "mcp tool call capture was not recorded"
        );
    }
}

pub fn spawn_capture(
    admin: Arc<dyn AdminClient>,
    auth: AuthContext,
    scanner: CaptureScanner,
    observation: McpCallObservation,
) {
    tokio::spawn(async move {
        record_capture(admin.as_ref(), &auth, &scanner, observation).await;
    });
}

pub fn spawn_agentic_capture(
    admin: Arc<dyn AdminClient>,
    rate_limiter: RateLimiter,
    auth: AuthContext,
    observation: McpCallObservation,
) {
    tokio::spawn(async move {
        let scanner = CaptureScanner::resolve(&admin, &rate_limiter, &auth).await;
        record_capture(admin.as_ref(), &auth, &scanner, observation).await;
    });
}

#[cfg(test)]
#[path = "capture_tests.rs"]
mod tests;
