use serde::de::DeserializeOwned;

use crate::client::Client;
use crate::transport::{ReqBuilder, encode_component};

pub use ellmgate_engine_api::session_export::{
    CreateSessionExportRequest, DepartmentAudience, ExportAccess, ExportPurpose, ExportSurface,
    SessionExportAccessVia, SessionExportAudience, SessionExportAudienceCandidates,
    SessionExportAudienceDepartment, SessionExportAudienceFlags, SessionExportAudienceRole,
    SessionExportAudienceUser, SessionExportList, SessionExportOwner, SessionExportPermissions,
    SessionExportPolicy, SessionExportPolicyStatus, SessionExportPreview,
    SessionExportPreviewRequest, SessionExportReceipt, SessionExportRedaction,
    SessionExportRevocation, SessionExportStats, SessionExportStatus, SessionExportSummary,
    ToolOutputMode,
};

pub const AUDIENCE_QUERY_MAX_CHARS: usize = 100;
pub const EXPORT_SURFACE: ExportSurface = ExportSurface::Tui;

pub trait PurposeText {
    fn as_str(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn description(&self) -> &'static str;
}

impl PurposeText for ExportPurpose {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Colleague => "colleague",
            Self::Support => "support",
            Self::Archive => "archive",
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::Colleague => "Colleague",
            Self::Support => "Support",
            Self::Archive => "Archive",
        }
    }

    fn description(&self) -> &'static str {
        match self {
            Self::Colleague => "Share with named users, roles or departments",
            Self::Support => "Share with your organisation's support team",
            Self::Archive => "Keep a sealed copy for records",
        }
    }
}

pub trait AccessText {
    fn label(&self) -> &'static str;
}

impl AccessText for ExportAccess {
    fn label(&self) -> &'static str {
        match self {
            Self::View => "view",
        }
    }
}

pub trait StatusText {
    fn label(&self) -> &'static str;
}

impl StatusText for SessionExportStatus {
    fn label(&self) -> &'static str {
        match self {
            Self::Live => "live",
            Self::Expired => "expired",
            Self::Revoked => "revoked",
        }
    }
}

fn first_non_blank(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find(|value| !value.trim().is_empty())
        .map(|value| value.to_string())
}

pub fn owner_label(owner: &SessionExportOwner) -> String {
    first_non_blank(&[&owner.display_name, &owner.email]).unwrap_or_else(|| owner.id.clone())
}

pub fn audience_user_label(user: &SessionExportAudienceUser) -> String {
    first_non_blank(&[&user.display_name, &user.email]).unwrap_or_else(|| user.id.clone())
}

pub fn display_title(summary: &SessionExportSummary) -> String {
    first_non_blank(&[&summary.title]).unwrap_or_else(|| String::from("Untitled session"))
}

pub fn view_audience(
    users: Vec<String>,
    roles: Vec<String>,
    departments: Vec<DepartmentAudience>,
) -> SessionExportAudience {
    SessionExportAudience {
        users: Some(users),
        roles: Some(roles),
        departments: Some(departments),
        access: Some(ExportAccess::View),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportScope {
    Mine,
    Shared,
}

impl ExportScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mine => "mine",
            Self::Shared => "shared",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Mine => "Mine",
            Self::Shared => "Shared with me",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionExportError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

pub const EXPORTS_DISABLED_MESSAGE: &str = "Session exports are disabled by your administrator";

impl SessionExportError {
    fn network() -> Self {
        Self {
            status: 0,
            code: String::from("network"),
            message: String::from("could not reach the engine"),
        }
    }

    fn decode(status: u16) -> Self {
        Self {
            status,
            code: String::from("invalid_response"),
            message: String::from("the engine sent an unexpected response"),
        }
    }

    pub fn from_body(status: u16, body: &[u8]) -> Self {
        let parsed = crate::client::engine_error(status, None, body);
        Self {
            status,
            code: parsed.code,
            message: parsed.message,
        }
    }

    pub fn is_disabled(&self) -> bool {
        self.code == "session_exports_disabled"
    }

    pub fn user_message(&self) -> String {
        let known = match self.code.as_str() {
            "session_exports_disabled" => Some(EXPORTS_DISABLED_MESSAGE),
            "session_not_found" => Some("That session no longer exists"),
            "not_found" => Some("That shared session was not found or you do not have access"),
            "preview_expired" => Some("The preview expired. Review the share again"),
            "bundle_too_large" => Some("This session is too large to share under your policy"),
            "invalid_request" => Some("The share request was rejected as invalid"),
            "console_unavailable" => Some("The Admin Console is unavailable. Try again shortly"),
            "not_signed_in" => Some("Sign in to share or view shared sessions"),
            "rate_limited" => Some("Too many requests. Wait a moment and try again"),
            "legal_hold" => Some("This shared session is on legal hold"),
            "idempotency_key_reused" => {
                Some("A different share with the same request is in progress")
            }
            "network" => Some("Could not reach the engine"),
            _ => None,
        };
        if let Some(text) = known {
            return text.to_string();
        }
        if self.status == 422 {
            return String::from("Sharing was blocked because the session contains secrets");
        }
        if !self.message.trim().is_empty() {
            return self.message.clone();
        }
        format!("Request failed (status {})", self.status)
    }
}

impl std::fmt::Display for SessionExportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.user_message())
    }
}

impl std::error::Error for SessionExportError {}

pub type ExportResult<T> = std::result::Result<T, SessionExportError>;

pub fn clamp_audience_query(query: &str) -> String {
    query
        .trim()
        .chars()
        .take(AUDIENCE_QUERY_MAX_CHARS)
        .collect()
}

async fn call<T: DeserializeOwned>(builder: ReqBuilder) -> ExportResult<T> {
    call_body::<ellmgate_engine_api::Data<T>>(builder)
        .await
        .map(ellmgate_engine_api::Data::into_inner)
}

async fn call_body<T: DeserializeOwned>(builder: ReqBuilder) -> ExportResult<T> {
    let response = builder
        .send()
        .await
        .map_err(|_| SessionExportError::network())?;
    let status = response.status().as_u16();
    let body = response
        .bytes()
        .await
        .map_err(|_| SessionExportError::network())?;
    if status >= 400 {
        return Err(SessionExportError::from_body(status, &body));
    }
    serde_json::from_slice(&body).map_err(|_| SessionExportError::decode(status))
}

impl Client {
    pub async fn session_export_policy(&self) -> ExportResult<SessionExportPolicyStatus> {
        call(self.request(reqwest::Method::GET, "/session-export-policy")).await
    }

    pub async fn preview_session_export(
        &self,
        session_id: &str,
        tag: Option<&str>,
    ) -> ExportResult<SessionExportPreview> {
        let body = SessionExportPreviewRequest {
            surface: EXPORT_SURFACE,
            tag: tag.map(str::to_string),
        };
        let path = format!("/sessions/{}/export-previews", encode_component(session_id));
        call(self.request(reqwest::Method::POST, &path).json(&body)).await
    }

    pub async fn export_session(
        &self,
        session_id: &str,
        request: &CreateSessionExportRequest,
    ) -> ExportResult<SessionExportReceipt> {
        let path = format!("/sessions/{}/exports", encode_component(session_id));
        call(
            self.request(reqwest::Method::POST, &path)
                .json(request)
                .idempotent(),
        )
        .await
    }

    pub async fn list_session_exports(
        &self,
        scope: ExportScope,
    ) -> ExportResult<SessionExportList> {
        let builder = self
            .request(reqwest::Method::GET, "/session-exports")
            .query(&[("scope", scope.as_str())]);
        call_body(builder).await
    }

    pub async fn search_export_audience(
        &self,
        query: &str,
    ) -> ExportResult<SessionExportAudienceCandidates> {
        let clamped = clamp_audience_query(query);
        let builder = self
            .request(reqwest::Method::GET, "/session-export-audience")
            .query(&[("query", clamped.as_str())]);
        call(builder).await
    }

    pub async fn revoke_session_export(
        &self,
        export_id: &str,
    ) -> ExportResult<SessionExportRevocation> {
        let path = format!(
            "/session-exports/{}/revocation",
            encode_component(export_id)
        );
        call(self.request(reqwest::Method::POST, &path)).await
    }
}

#[cfg(test)]
#[path = "session_export_tests.rs"]
mod tests;
