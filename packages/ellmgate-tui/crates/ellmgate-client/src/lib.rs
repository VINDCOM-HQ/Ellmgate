mod client;
mod compatibility;
mod enrollment;
pub use desktop_oidc::refusal as idp_refusal;
mod models;
mod pty;
mod session_bearer;
mod session_expiry;
mod session_export;
#[cfg(test)]
mod test_http;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
mod transport;
mod turn_refusal;

pub use ellmgate_engine_api as api;

pub use client::{
    AuditDelivery, Client, EngineError, EngineIncompatible, IMPROVEMENT_UNAVAILABLE_CODE,
    ListedTriggerResult, POLICY_HOLD_CODE, TurnRequest, client_identity, is_engine_update_required,
    is_gone, is_improvement_unavailable, is_policy_hold,
};
pub use compatibility::compatibility_of;
pub use enrollment::{
    ALREADY_NOT_ENROLLED, EnrollmentChange, EnrollmentError, NOTHING_RECORDED_REASON,
    NotEnrolledReason, PreparedEnrollment, TRUST_SET_ASIDE_REASON, console_host_preview,
    deployment_fingerprint, displayable, group_fingerprint, not_enrolled_report, render_status,
    state_label, user_key_summary,
};
pub use models::{McpReply, ProvisionOutcome};
pub use pty::{PtyConnection, PtyOutput};
pub use session_bearer::{SessionBearerError, SessionEnd};
pub use session_expiry::{
    ExpiryReason, REAUTHENTICATION_REQUIRED_CODE, SESSION_EXPIRED_CODE, SessionExpired,
    is_session_expired,
};
pub use session_export::{
    AUDIENCE_QUERY_MAX_CHARS, AccessText, CreateSessionExportRequest, DepartmentAudience,
    EXPORT_SURFACE, EXPORTS_DISABLED_MESSAGE, ExportAccess, ExportPurpose, ExportResult,
    ExportScope, PurposeText, SessionExportAccessVia, SessionExportAudience,
    SessionExportAudienceCandidates, SessionExportAudienceDepartment, SessionExportAudienceFlags,
    SessionExportAudienceRole, SessionExportAudienceUser, SessionExportError, SessionExportList,
    SessionExportOwner, SessionExportPermissions, SessionExportPolicy, SessionExportPolicyStatus,
    SessionExportPreview, SessionExportReceipt, SessionExportRedaction, SessionExportRevocation,
    SessionExportStats, SessionExportStatus, SessionExportSummary, StatusText, ToolOutputMode,
    audience_user_label, clamp_audience_query, display_title, owner_label, view_audience,
};
pub use turn_refusal::{
    CONFIG_PENDING_CODE, CatalogSelection, DEVICE_KEY_UNAVAILABLE_CODE, DeviceKeyReason,
    MAX_REFUSAL_SUGGESTIONS, MODEL_NOT_AVAILABLE_CODE, ModelKey, ModelSuggestion, SelectionCheck,
    TurnRefusal, TurnRefused, classify_turn_error,
};

pub fn session_expired_event(event: &api::event_data::SignInExpiredEvent) -> SessionExpired {
    session_expiry::from_event(event)
}
