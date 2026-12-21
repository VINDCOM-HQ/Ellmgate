use ellmgate_engine_api::turn_error::TurnErrorCode;
use ellmgate_gateway_api::turn::{TurnCompaction, TurnRequest};
use ellmgate_gateway_api::turn_events::{
    BudgetWarned, ProviderRetryStage, RateLimitSnapshot, SubagentDelta, SubagentDone,
    SubagentFailed, SubagentStarted, ToolEnded, ToolStarted, TurnEvent, TurnFailed,
    TurnFailureCode, TurnUsage,
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::mpsc;

pub use crate::gateway_budget::{BUDGET_WARNING_HEADER, budget_warning_from};
use crate::gateway_failure::{
    AuthRejection, GATEWAY_CONNECTION_LOST_MESSAGE, GATEWAY_NO_RESPONSE_MESSAGE,
    GATEWAY_STALLED_MESSAGE, GATEWAY_TRUNCATED_MESSAGE, StreamLimits,
};

#[derive(Debug, Clone, PartialEq)]
pub enum GatewayToolEvent {
    Started(ToolStarted),
    Ended(ToolEnded),
    SubagentStarted(SubagentStarted),
    SubagentDelta(SubagentDelta),
    SubagentDone(SubagentDone),
    SubagentFailed(SubagentFailed),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GatewayFailure {
    pub code: TurnErrorCode,
    pub message: String,
}

impl GatewayFailure {
    #[must_use]
    pub fn new(code: TurnErrorCode, message: &str) -> Self {
        Self {
            code,
            message: message.to_string(),
        }
    }

    #[must_use]
    pub fn protocol() -> Self {
        Self::new(TurnErrorCode::GatewayProtocol, GATEWAY_PROTOCOL_MESSAGE)
    }

    #[must_use]
    pub fn overflow() -> Self {
        Self::new(
            TurnErrorCode::ContextLengthExceeded,
            crate::compaction::OVERFLOW_MESSAGE,
        )
    }
}

#[must_use]
pub fn engine_code(code: TurnFailureCode) -> TurnErrorCode {
    match code {
        TurnFailureCode::ProviderRejected => TurnErrorCode::ProviderRejected,
        TurnFailureCode::ProviderUnauthorized => TurnErrorCode::ProviderUnauthorized,
        TurnFailureCode::ProviderRateLimited => TurnErrorCode::ProviderRateLimited,
        TurnFailureCode::ProviderUnavailable => TurnErrorCode::ProviderUnavailable,
        TurnFailureCode::ProviderTimeout => TurnErrorCode::ProviderTimeout,
        TurnFailureCode::ProviderNotConfigured => TurnErrorCode::ProviderNotConfigured,
        TurnFailureCode::ProviderCredentialRequired => TurnErrorCode::ProviderCredentialRequired,
        TurnFailureCode::AttachmentRefused => TurnErrorCode::AttachmentRefused,
        TurnFailureCode::DeviceRefused => TurnErrorCode::DeviceRefused,
        TurnFailureCode::UpstreamFailed => TurnErrorCode::UpstreamError,
        TurnFailureCode::ContextLengthExceeded => TurnErrorCode::ContextLengthExceeded,
        TurnFailureCode::ModelNotAvailable => TurnErrorCode::ModelNotAvailable,
        TurnFailureCode::PromptTooLargeForPolicy => TurnErrorCode::PromptTooLargeForPolicy,
        TurnFailureCode::ContentPolicyBlocked => TurnErrorCode::ContentPolicyBlocked,
        TurnFailureCode::DlpBlocked | TurnFailureCode::DlpReplyWithheld => {
            TurnErrorCode::DlpBlocked
        }
        TurnFailureCode::QuotaExceeded => TurnErrorCode::QuotaExceeded,
        TurnFailureCode::BudgetExceeded => TurnErrorCode::BudgetExceeded,
        TurnFailureCode::RateLimited => TurnErrorCode::RateLimited,
        TurnFailureCode::AccountSuspended => TurnErrorCode::AccountSuspended,
        TurnFailureCode::LicenseRequired => TurnErrorCode::LicenseRequired,
        TurnFailureCode::Forbidden => TurnErrorCode::Forbidden,
        TurnFailureCode::MandatoryRetrievalUnavailable => {
            TurnErrorCode::MandatoryRetrievalUnavailable
        }
        TurnFailureCode::ToolDenied | TurnFailureCode::ApprovalRequired => {
            TurnErrorCode::ToolDenied
        }
        TurnFailureCode::ToolNotAllowed => TurnErrorCode::ToolNotAllowed,
        TurnFailureCode::AdvisorBlocked => TurnErrorCode::AdvisorBlocked,
        TurnFailureCode::AdvisorUnavailable => TurnErrorCode::AdvisorUnavailable,
        TurnFailureCode::McpAuthorizationRequired => TurnErrorCode::McpAuthorizationRequired,
        TurnFailureCode::McpServerUnavailable => TurnErrorCode::McpServerUnavailable,
        TurnFailureCode::McpToolTimeout => TurnErrorCode::McpToolTimeout,
        TurnFailureCode::ConsoleUnavailable => TurnErrorCode::ConsoleUnavailable,
        TurnFailureCode::AccountingUnavailable => TurnErrorCode::AccountingUnavailable,
        TurnFailureCode::Unauthorized => TurnErrorCode::SessionExpired,
        TurnFailureCode::TurnFailed => TurnErrorCode::TurnFailed,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum GatewayEvent {
    Delta(String),
    Reasoning(String),
    ToolCall {
        id: String,
        name: String,
        arguments: String,
    },
    Usage(TurnUsage),
    RateLimit(RateLimitSnapshot),
    Done(String),
    DlpRedactions(usize),
    AttachmentsOmitted(usize),
    BudgetWarned(BudgetWarned),
    NoticeSkipped,
    ProviderRetry(ProviderRetryStage),
    ContextCompacted,
    GatewayTool(GatewayToolEvent),
    Error(GatewayFailure),
    UsageDenied(Value),
    Refused(Value),
    Unauthorized(AuthRejection),
}

#[derive(Debug, PartialEq)]
pub struct Frame {
    pub event: String,
    pub data: String,
}

#[derive(Clone, Debug)]
pub struct Endpoint {
    pub base_url: String,
    pub token: String,
}

pub(crate) fn configured_base_url() -> Option<String> {
    crate::config_get::gateway_url().or_else(|| {
        crate::config::development_env("ELLMGATE_GATEWAY_URL").filter(|url| !url.trim().is_empty())
    })
}

pub(crate) fn resolve_base_url(configured: Option<String>) -> anyhow::Result<String> {
    let raw = configured.ok_or_else(|| {
        anyhow::anyhow!("No gateway is configured. The admin console must provision a gateway URL.")
    })?;
    crate::gateway_device::base_url(&raw)
}

pub fn resolve_endpoint() -> anyhow::Result<Endpoint> {
    let base_url = resolve_base_url(configured_base_url())?;
    let token = crate::provision::read_bearer()
        .filter(|token| !token.trim().is_empty())
        .or_else(|| {
            crate::config::development_env("ELLMGATE_GATEWAY_TOKEN")
                .filter(|token| !token.trim().is_empty())
        })
        .ok_or_else(|| {
            anyhow::anyhow!("No session token available for the gateway. Sign in again.")
        })?;
    Ok(Endpoint { base_url, token })
}

pub fn endpoint() -> Option<Endpoint> {
    resolve_endpoint().ok()
}

const MAX_TURN_FRAME_BYTES: usize = 4 * 1024 * 1024;

impl From<ellmgate_sse::Event> for Frame {
    fn from(event: ellmgate_sse::Event) -> Self {
        Self {
            event: event.event,
            data: event.data,
        }
    }
}

impl Frame {
    fn is_terminal(&self) -> bool {
        TurnEvent::is_terminal(&self.event)
    }
}

pub fn turn_stream_parser() -> ellmgate_sse::Parser {
    ellmgate_sse::Parser::new(ellmgate_sse::Limits {
        max_line_bytes: MAX_TURN_FRAME_BYTES,
        max_event_bytes: MAX_TURN_FRAME_BYTES,
    })
}

pub const GATEWAY_PROTOCOL_MESSAGE: &str = "The gateway sent a reply this engine cannot read. Update the engine and the gateway to the same release.";

fn failure_event(failure: TurnFailed) -> GatewayEvent {
    match failure.code {
        TurnFailureCode::QuotaExceeded => GatewayEvent::UsageDenied(
            crate::quota_error::quota_session_error(failure.limit.as_ref(), None),
        ),
        TurnFailureCode::AccountSuspended => {
            GatewayEvent::UsageDenied(crate::quota_error::suspended_session_error())
        }
        code => GatewayEvent::Error(GatewayFailure {
            code: engine_code(code),
            message: failure_message(code),
        }),
    }
}

fn failure_message(code: TurnFailureCode) -> String {
    match code {
        TurnFailureCode::ContextLengthExceeded => crate::compaction::OVERFLOW_MESSAGE.to_string(),
        other => crate::gateway_failure::coded_message(Some(other.as_str()))
            .unwrap_or(other.message())
            .to_string(),
    }
}

pub fn turn_event_to_gateway_event(event: TurnEvent) -> GatewayEvent {
    match event {
        TurnEvent::Delta(delta) => GatewayEvent::Delta(delta.content),
        TurnEvent::Reasoning(delta) => GatewayEvent::Reasoning(delta.thinking),
        TurnEvent::ToolCall(call) => GatewayEvent::ToolCall {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
        },
        TurnEvent::Usage(usage) => GatewayEvent::Usage(usage),
        TurnEvent::RateLimit(snapshot) => GatewayEvent::RateLimit(snapshot),
        TurnEvent::Done(finished) => GatewayEvent::Done(finished.finish_reason.as_str().to_owned()),
        TurnEvent::Error(failure) => failure_event(failure),
        TurnEvent::Compaction(_) => GatewayEvent::ContextCompacted,
        TurnEvent::ProviderRetry(retry) => GatewayEvent::ProviderRetry(retry.stage),
        TurnEvent::ToolStart(started) => {
            GatewayEvent::GatewayTool(GatewayToolEvent::Started(started))
        }
        TurnEvent::ToolEnd(ended) => GatewayEvent::GatewayTool(GatewayToolEvent::Ended(ended)),
        TurnEvent::SubagentStart(started) => {
            GatewayEvent::GatewayTool(GatewayToolEvent::SubagentStarted(started))
        }
        TurnEvent::SubagentDelta(delta) => {
            GatewayEvent::GatewayTool(GatewayToolEvent::SubagentDelta(delta))
        }
        TurnEvent::SubagentDone(done) => {
            GatewayEvent::GatewayTool(GatewayToolEvent::SubagentDone(done))
        }
        TurnEvent::SubagentError(failed) => {
            GatewayEvent::GatewayTool(GatewayToolEvent::SubagentFailed(failed))
        }
        TurnEvent::BudgetWarning(warned) => GatewayEvent::BudgetWarned(warned),
        TurnEvent::ApprovalRequested(_) => GatewayEvent::Error(GatewayFailure {
            code: engine_code(TurnFailureCode::ApprovalRequired),
            message: failure_message(TurnFailureCode::ApprovalRequired),
        }),
        TurnEvent::ApprovalResolved(_) => GatewayEvent::NoticeSkipped,
    }
}

pub fn frame_to_event(frame: &Frame) -> GatewayEvent {
    match TurnEvent::decode(&frame.event, &frame.data) {
        Ok(event) => turn_event_to_gateway_event(event),
        Err(error) if TurnEvent::is_notice(&frame.event) => {
            tracing::warn!(event = %frame.event, error = %error, "gateway turn notice skipped");
            GatewayEvent::NoticeSkipped
        }
        Err(error) => {
            tracing::error!(event = %frame.event, error = %error, "gateway turn stream frame rejected");
            GatewayEvent::Error(GatewayFailure::protocol())
        }
    }
}

pub const TURN_SESSION_FIELD: &str = "sessionId";

#[derive(Debug, Clone, PartialEq)]
pub struct TurnCall {
    pub session_id: ellmgate_gateway_api::Uuid,
    pub request: TurnRequest,
}

pub fn turn_request(body: &Value) -> Result<TurnCall, serde_json::Error> {
    let session_id = ellmgate_gateway_api::Uuid::deserialize(
        body.get(TURN_SESSION_FIELD).unwrap_or(&Value::Null),
    )?;
    let rest: serde_json::Map<String, Value> = body
        .as_object()
        .map(|map| {
            map.iter()
                .filter(|(key, _)| key.as_str() != TURN_SESSION_FIELD)
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default();
    let request = TurnRequest {
        compaction: TurnCompaction::Client,
        ..TurnRequest::deserialize(Value::Object(rest))?
    };
    Ok(TurnCall {
        session_id,
        request,
    })
}

#[must_use]
pub fn turns_endpoint(base_url: &str, session_id: ellmgate_gateway_api::Uuid) -> String {
    format!(
        "{}/api/v1/sessions/{session_id}/turns",
        base_url.trim_end_matches('/')
    )
}

pub const DLP_REDACTIONS_HEADER: &str = "x-ellmgate-dlp-redactions";
pub const ATTACHMENTS_OMITTED_HEADER: &str = "x-ellmgate-attachments-omitted";
pub const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
pub const CONTEXT_LENGTH_EXCEEDED: &str = "context_length_exceeded";

pub const TRACEPARENT_HEADER: &str = "traceparent";

fn lower_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn new_traceparent() -> Option<(String, String)> {
    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes).ok()?;
    let (trace_bytes, span_bytes) = bytes.split_at(16);
    if trace_bytes.iter().all(|byte| *byte == 0) || span_bytes.iter().all(|byte| *byte == 0) {
        return None;
    }
    let trace_id = lower_hex(trace_bytes);
    let header = format!("00-{trace_id}-{}-01", lower_hex(span_bytes));
    Some((header, trace_id))
}

fn header_count(headers: &reqwest::header::HeaderMap, name: &str) -> Option<usize> {
    let raw = headers.get(name)?.to_str().ok()?.trim();
    let count = raw.parse::<usize>().ok()?;
    (count > 0).then_some(count)
}

fn dlp_redactions_from(headers: &reqwest::header::HeaderMap) -> Option<usize> {
    header_count(headers, DLP_REDACTIONS_HEADER)
}

pub(crate) fn attachments_omitted_from(headers: &reqwest::header::HeaderMap) -> Option<usize> {
    header_count(headers, ATTACHMENTS_OMITTED_HEADER)
}

async fn refusal_body(response: reqwest::Response) -> Vec<u8> {
    let limit = ellmgate_engine_api::errors::MAX_ERROR_BODY_BYTES + 1;
    let mut stream = response.bytes_stream();
    let mut body = Vec::new();
    while body.len() < limit {
        match stream.next().await {
            Some(Ok(chunk)) => {
                body.extend_from_slice(&chunk[..chunk.len().min(limit - body.len())])
            }
            Some(Err(_)) | None => break,
        }
    }
    body
}

const POLICY_REFUSALS: [TurnFailureCode; 4] = [
    TurnFailureCode::DlpBlocked,
    TurnFailureCode::AdvisorBlocked,
    TurnFailureCode::AdvisorUnavailable,
    TurnFailureCode::ToolNotAllowed,
];

fn policy_refusal(code: Option<&str>) -> Option<GatewayFailure> {
    let code = code?;
    let refused = POLICY_REFUSALS
        .into_iter()
        .find(|candidate| candidate.as_str() == code)?;
    Some(GatewayFailure::new(engine_code(refused), refused.message()))
}

fn licence_refusal(code: Option<&str>) -> Option<GatewayFailure> {
    let required = TurnFailureCode::LicenseRequired;
    (code? == required.as_str())
        .then(|| GatewayFailure::new(engine_code(required), required.message()))
}

fn refusal_event(
    status: reqwest::StatusCode,
    device: Option<crate::gateway_device::DeviceRefusal>,
    refusal: &crate::gateway_failure::GatewayRefusal,
    retry_after_seconds: Option<u64>,
) -> GatewayEvent {
    let code = refusal.code();
    if let Some(device) = device {
        return GatewayEvent::Error(GatewayFailure::new(
            TurnErrorCode::DeviceRefused,
            device.message(),
        ));
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return GatewayEvent::Unauthorized(crate::gateway_failure::auth_rejection(code));
    }
    if let Some(error) = crate::turn_gate::gateway_refusal(code) {
        return GatewayEvent::Refused(error);
    }
    if let Some(failure) = crate::gateway_failure::coded_failure(code) {
        return GatewayEvent::Error(failure);
    }
    if let Some(failure) = policy_refusal(code) {
        return GatewayEvent::Error(failure);
    }
    if let Some(failure) = crate::gateway_failure::attachment_refusal(code) {
        return GatewayEvent::Error(failure);
    }
    if let Some(failure) = licence_refusal(code) {
        return GatewayEvent::Error(failure);
    }
    if let Some(denial) =
        crate::quota_error::UsageDenial::from_code(code, refusal.details(), retry_after_seconds)
    {
        return GatewayEvent::UsageDenied(denial.session_error());
    }
    if code == Some(CONTEXT_LENGTH_EXCEEDED) {
        return GatewayEvent::Error(GatewayFailure::overflow());
    }
    GatewayEvent::Refused(crate::gateway_failure::request_failed(status))
}

pub async fn stream_turn(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    body: &Value,
    tx: mpsc::Sender<GatewayEvent>,
) -> anyhow::Result<()> {
    match turn_request(body) {
        Ok(request) => stream_completion(client, base_url, token, &request, tx).await,
        Err(error) => {
            tracing::error!(error = %error, "engine turn body does not match the gateway turn contract");
            let _ = tx
                .send(GatewayEvent::Error(GatewayFailure::protocol()))
                .await;
            Ok(())
        }
    }
}

pub async fn stream_completion(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    body: &TurnCall,
    tx: mpsc::Sender<GatewayEvent>,
) -> anyhow::Result<()> {
    stream_completion_within(client, base_url, token, body, tx, StreamLimits::default()).await
}

enum StreamFailure {
    InvalidEndpoint,
    NoResponse,
    Stalled,
    ConnectionLost(reqwest::Error),
    Truncated,
    Unreadable,
}

impl StreamFailure {
    fn code(&self) -> TurnErrorCode {
        match self {
            Self::InvalidEndpoint => TurnErrorCode::GatewayUnreachable,
            Self::NoResponse => TurnErrorCode::GatewayNoResponse,
            Self::Stalled => TurnErrorCode::GatewayStalled,
            Self::ConnectionLost(_) => TurnErrorCode::GatewayUnreachable,
            Self::Truncated => TurnErrorCode::GatewayTruncated,
            Self::Unreadable => TurnErrorCode::GatewayProtocol,
        }
    }

    fn message(&self) -> &'static str {
        match self {
            Self::InvalidEndpoint => crate::gateway_device::INVALID_GATEWAY_URL,
            Self::NoResponse => GATEWAY_NO_RESPONSE_MESSAGE,
            Self::Stalled => GATEWAY_STALLED_MESSAGE,
            Self::ConnectionLost(_) => GATEWAY_CONNECTION_LOST_MESSAGE,
            Self::Truncated => GATEWAY_TRUNCATED_MESSAGE,
            Self::Unreadable => GATEWAY_PROTOCOL_MESSAGE,
        }
    }
}

pub async fn stream_completion_within(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    body: &TurnCall,
    tx: mpsc::Sender<GatewayEvent>,
    limits: StreamLimits,
) -> anyhow::Result<()> {
    if let Err(failure) = relay_completion(client, base_url, token, body, &tx, limits).await {
        let event = GatewayFailure::new(failure.code(), failure.message());
        match failure {
            StreamFailure::InvalidEndpoint => {
                tracing::warn!("the gateway request was refused because its URL is invalid")
            }
            StreamFailure::ConnectionLost(error) => {
                tracing::warn!(error = %error.without_url(), "gateway connection failed")
            }
            StreamFailure::NoResponse => {
                tracing::error!(
                    timeout_secs = limits.response.as_secs(),
                    "gateway did not respond"
                )
            }
            StreamFailure::Stalled => {
                tracing::error!(
                    timeout_secs = limits.idle.as_secs(),
                    "gateway stream stalled"
                )
            }
            StreamFailure::Truncated => {
                tracing::error!("gateway turn stream ended before its terminal event")
            }
            StreamFailure::Unreadable => {
                tracing::error!("gateway turn stream is not a readable event stream")
            }
        }
        let _ = tx.send(GatewayEvent::Error(event)).await;
    }
    Ok(())
}

async fn relay_completion(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    body: &TurnCall,
    tx: &mpsc::Sender<GatewayEvent>,
    limits: StreamLimits,
) -> Result<(), StreamFailure> {
    let endpoint = turns_endpoint(base_url, body.session_id);
    let mut request =
        crate::gateway_device::request(client, reqwest::Method::POST, &endpoint, token)
            .map_err(|_| StreamFailure::InvalidEndpoint)?
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .body(serde_json::to_vec(&body.request).unwrap_or_default());
    if let Some((traceparent, trace_id)) = new_traceparent() {
        tracing::debug!(trace_id = %trace_id, "gateway request");
        request = request.header(TRACEPARENT_HEADER, traceparent);
    }

    let response = tokio::time::timeout(limits.response, request.send())
        .await
        .map_err(|_| StreamFailure::NoResponse)?
        .map_err(StreamFailure::ConnectionLost)?;
    if !response.status().is_success() {
        let status = response.status();
        let headers = response.headers().clone();
        let device = crate::gateway_device::observe(status.as_u16(), &headers);
        let body = tokio::time::timeout(limits.idle, refusal_body(response))
            .await
            .unwrap_or_default();
        let refusal = crate::gateway_failure::GatewayRefusal::parse(
            headers
                .get(ERROR_CODE_HEADER)
                .and_then(|value| value.to_str().ok()),
            &body,
        );
        tracing::error!(
            status = status.as_u16(),
            code = refusal.code().unwrap_or("none"),
            "gateway request failed"
        );
        let event = refusal_event(
            status,
            device,
            &refusal,
            crate::quota_error::retry_after_seconds(&headers),
        );
        let _ = tx.send(event).await;
        return Ok(());
    }

    if let Some(count) = dlp_redactions_from(response.headers())
        && tx.send(GatewayEvent::DlpRedactions(count)).await.is_err()
    {
        return Ok(());
    }

    if let Some(count) = attachments_omitted_from(response.headers())
        && tx
            .send(GatewayEvent::AttachmentsOmitted(count))
            .await
            .is_err()
    {
        return Ok(());
    }

    if let Some(warned) = budget_warning_from(response.headers())
        && tx.send(GatewayEvent::BudgetWarned(warned)).await.is_err()
    {
        return Ok(());
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if !ellmgate_sse::is_event_stream(content_type) {
        return Err(StreamFailure::Unreadable);
    }

    let mut stream = response.bytes_stream();
    let mut parser = turn_stream_parser();
    let mut terminal_seen = false;
    let mut deadline = tokio::time::Instant::now() + limits.idle;
    loop {
        let chunk = tokio::time::timeout_at(deadline, stream.next())
            .await
            .map_err(|_| StreamFailure::Stalled)?;
        let Some(chunk) = chunk else {
            break;
        };
        let bytes = chunk.map_err(StreamFailure::ConnectionLost)?;
        let events = parser.push(&bytes).map_err(|_| StreamFailure::Unreadable)?;
        for frame in events.into_iter().map(Frame::from) {
            deadline = tokio::time::Instant::now() + limits.idle;
            terminal_seen |= frame.is_terminal();
            if tx.send(frame_to_event(&frame)).await.is_err() {
                return Ok(());
            }
        }
    }
    for frame in parser.finish().into_iter().map(Frame::from) {
        terminal_seen |= frame.is_terminal();
        if tx.send(frame_to_event(&frame)).await.is_err() {
            return Ok(());
        }
    }
    if terminal_seen {
        Ok(())
    } else {
        Err(StreamFailure::Truncated)
    }
}

#[cfg(test)]
#[path = "gateway_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "gateway_budget_tests.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "gateway_dlp_header_tests.rs"]
mod dlp_header_tests;

#[cfg(test)]
#[path = "gateway_stream_failure_tests.rs"]
mod stream_failure_tests;

#[cfg(test)]
#[path = "gateway_usage_refusal_tests.rs"]
mod usage_refusal_tests;
