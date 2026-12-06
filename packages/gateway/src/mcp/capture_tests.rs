use std::sync::Mutex;

use async_trait::async_trait;
use gateway_core::content_dlp::ScanOutcome;
use gateway_core::error::{GatewayError, Result as GatewayResult};

use super::*;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

const SERVER_ID: &str = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID: &str = "01936f3e-8a4b-7c2d-9e1f-0a1b2c3d4e5f";

#[derive(Default)]
struct RedactingScanner {
    surfaces: Mutex<Vec<&'static str>>,
    fail_on: Option<&'static str>,
}

impl RedactingScanner {
    fn surfaces(&self) -> Vec<&'static str> {
        self.surfaces
            .lock()
            .map(|seen| seen.clone())
            .unwrap_or_default()
    }
}

#[async_trait]
impl ContentScanner for RedactingScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        ctx: &DlpScanContext,
        inbound: &str,
    ) -> GatewayResult<ScanOutcome> {
        if let Ok(mut seen) = self.surfaces.lock() {
            seen.push(ctx.surface);
        }
        if self.fail_on == Some(ctx.surface) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(ScanOutcome::untouched(
            inbound.replace("hunter2", "[REDACTED]"),
        ))
    }
}

fn auth() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(Uuid::from_u128(1)),
        UserId::new(Uuid::from_u128(2)),
    )
}

fn observation(outcome: Result<McpToolCallOutcome, McpToolError>) -> McpCallObservation {
    McpCallObservation {
        target: McpCaptureTarget {
            mcp_server_id: SERVER_ID.to_string(),
            tool_name: "search".to_string(),
            wire_name: "jira_search".to_string(),
        },
        surface: McpCallSurface::Engine,
        started_at: DateTime::parse_from_rfc3339("2026-11-28T09:30:00Z")
            .map(|at| at.with_timezone(&Utc))
            .unwrap_or_default(),
        duration: Duration::from_millis(120),
        arguments: "{\"password\":\"hunter2\"}".to_string(),
        arguments_redacted: false,
        outcome,
        request_id: Some(REQUEST_ID.to_string()),
        session_id: None,
    }
}

fn answered(text: &str) -> Result<McpToolCallOutcome, McpToolError> {
    Ok(McpToolCallOutcome {
        text: text.to_string(),
        is_error: false,
    })
}

async fn built(scanner: &CaptureScanner, observed: McpCallObservation) -> McpToolCallCapture {
    build_capture(&auth(), scanner, observed)
        .await
        .unwrap_or_else(|| panic!("a capture is built"))
}

#[tokio::test]
async fn without_a_scanner_only_the_metadata_is_kept() {
    let capture = built(&CaptureScanner::Absent, observation(answered("hunter2"))).await;
    assert!(capture.payloads_withheld);
    assert!(capture.arguments.is_none());
    assert!(capture.result.is_none());
    assert_eq!(capture.tool_name, "search");
    assert_eq!(capture.wire_name, "jira_search");
    assert_eq!(capture.mcp_server_id, SERVER_ID);
    assert_eq!(capture.user_id, Uuid::from_u128(2).to_string());
    assert_eq!(capture.request_id.as_deref(), Some(REQUEST_ID));
    assert_eq!(capture.duration_ms, 120);
    assert_eq!(capture.outcome, McpCallOutcome::Completed);
    assert_eq!(capture.occurred_at, "2026-11-28T09:30:00.000Z");
}

#[tokio::test]
async fn an_unreadable_dlp_policy_withholds_the_payloads() {
    let capture = built(&CaptureScanner::Unreadable, observation(answered("x"))).await;
    assert!(capture.payloads_withheld);
    assert!(capture.arguments.is_none());
    assert!(capture.result.is_none());
}

#[tokio::test]
async fn an_installed_scanner_redacts_arguments_as_mcp_call_and_the_result_as_tool_result() {
    let scanner = Arc::new(RedactingScanner::default());
    let capture = built(
        &CaptureScanner::Installed(scanner.clone()),
        observation(answered("the password is hunter2")),
    )
    .await;
    assert!(!capture.payloads_withheld);
    assert_eq!(
        capture.arguments.as_deref(),
        Some("{\"password\":\"[REDACTED]\"}")
    );
    assert_eq!(
        capture.result.as_deref(),
        Some("the password is [REDACTED]")
    );
    assert_eq!(
        scanner.surfaces(),
        vec![DLP_SURFACE_MCP_CALL, DLP_SURFACE_TOOL_RESULT]
    );
}

#[tokio::test]
async fn arguments_already_redacted_by_the_call_are_not_scanned_twice() {
    let scanner = Arc::new(RedactingScanner::default());
    let mut observed = observation(answered("ok"));
    observed.arguments = "{\"q\":\"[REDACTED]\"}".to_string();
    observed.arguments_redacted = true;
    let capture = built(&CaptureScanner::Installed(scanner.clone()), observed).await;
    assert_eq!(capture.arguments.as_deref(), Some("{\"q\":\"[REDACTED]\"}"));
    assert_eq!(scanner.surfaces(), vec![DLP_SURFACE_TOOL_RESULT]);
}

#[tokio::test]
async fn a_scan_that_fails_withholds_every_payload_rather_than_storing_it_unredacted() {
    for surface in [DLP_SURFACE_MCP_CALL, DLP_SURFACE_TOOL_RESULT] {
        let scanner = Arc::new(RedactingScanner {
            fail_on: Some(surface),
            ..RedactingScanner::default()
        });
        let capture = built(
            &CaptureScanner::Installed(scanner),
            observation(answered("hunter2")),
        )
        .await;
        assert!(capture.payloads_withheld, "{surface}");
        assert!(capture.arguments.is_none(), "{surface}");
        assert!(capture.result.is_none(), "{surface}");
    }
}

#[tokio::test]
async fn a_timed_out_call_is_recorded_as_timed_out_with_no_result() {
    let scanner = Arc::new(RedactingScanner::default());
    let capture = built(
        &CaptureScanner::Installed(scanner),
        observation(Err(McpToolError::Timeout)),
    )
    .await;
    assert_eq!(capture.outcome, McpCallOutcome::TimedOut);
    assert!(capture.result.is_none());
    assert!(capture.arguments.is_some());
    let failed = built(
        &CaptureScanner::Absent,
        observation(Err(McpToolError::Unavailable)),
    )
    .await;
    assert_eq!(failed.outcome, McpCallOutcome::Failed);
}

#[tokio::test]
async fn a_tool_error_result_is_flagged() {
    let capture = built(
        &CaptureScanner::Absent,
        observation(Ok(McpToolCallOutcome {
            text: "boom".to_string(),
            is_error: true,
        })),
    )
    .await;
    assert!(capture.is_error);
    assert_eq!(capture.outcome, McpCallOutcome::Completed);
}

#[tokio::test]
async fn each_payload_is_capped_at_64_kib() {
    let scanner = Arc::new(RedactingScanner::default());
    let capture = built(
        &CaptureScanner::Installed(scanner),
        observation(answered(&"r".repeat(MCP_CAPTURE_PAYLOAD_MAX_BYTES + 1))),
    )
    .await;
    assert!(capture.result_truncated);
    assert!(!capture.arguments_truncated);
    assert_eq!(
        capture.result.map(|text| text.len()),
        Some(MCP_CAPTURE_PAYLOAD_MAX_BYTES)
    );
}

#[tokio::test]
async fn a_server_without_a_uuid_id_is_not_captured_and_a_bad_request_id_is_dropped() {
    let mut observed = observation(answered("ok"));
    observed.target.mcp_server_id = "srv-github".to_string();
    assert!(
        build_capture(&auth(), &CaptureScanner::Absent, observed)
            .await
            .is_none()
    );
    let mut observed = observation(answered("ok"));
    observed.request_id = Some("not-a-uuid".to_string());
    assert!(
        built(&CaptureScanner::Absent, observed)
            .await
            .request_id
            .is_none()
    );
}

#[tokio::test]
async fn a_capture_is_posted_once_to_the_console() {
    let admin = FakeAdmin::default();
    record_capture(
        &admin,
        &auth(),
        &CaptureScanner::Absent,
        observation(answered("ok")),
    )
    .await;
    let posted = admin.mcp_tool_calls();
    assert_eq!(posted.len(), 1);
    assert!(posted[0].payloads_withheld);
}

#[tokio::test]
async fn a_refused_capture_post_is_swallowed() {
    let admin = FakeAdmin {
        mcp_tool_calls_refused: true,
        ..FakeAdmin::default()
    };
    record_capture(
        &admin,
        &auth(),
        &CaptureScanner::Absent,
        observation(answered("ok")),
    )
    .await;
    assert!(admin.mcp_tool_calls().is_empty());
}

#[test]
fn redacting_a_payload_for_capture_records_no_dlp_event_of_its_own() {
    let context = scan_context(
        gateway_core::content_dlp::DLP_SURFACE_MCP_CALL,
        &observation(answered("done")),
    );
    assert_eq!(
        context.recording,
        gateway_core::content_dlp::DlpRecording::Nothing
    );
}
