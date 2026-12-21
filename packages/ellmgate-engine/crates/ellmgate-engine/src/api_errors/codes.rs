use axum::http::StatusCode;
use ellmgate_engine_store::StoreError;

use crate::store::RepoError;

macro_rules! error_codes {
    ($($variant:ident => $code:literal, $status:ident, $message:literal;)+) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum ErrorCode {
            $($variant,)+
        }

        impl ErrorCode {
            pub const ALL: &'static [ErrorCode] = &[$(Self::$variant,)+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $code,)+
                }
            }

            pub const fn status(self) -> StatusCode {
                match self {
                    $(Self::$variant => StatusCode::$status,)+
                }
            }

            pub const fn message(self) -> &'static str {
                match self {
                    $(Self::$variant => $message,)+
                }
            }
        }
    };
}

error_codes! {
    NotFound => "not_found", NOT_FOUND, "Not found";
    InvalidId => "invalid_id", BAD_REQUEST, "The id is not valid";
    InvalidRequest => "invalid_request", BAD_REQUEST, "The request is not valid";
    InvalidWorkspace => "invalid_workspace", BAD_REQUEST, "The workspace path is not valid";
    PayloadTooLarge => "payload_too_large", PAYLOAD_TOO_LARGE, "The request body is too large";
    UnsupportedMediaType => "unsupported_media_type", UNSUPPORTED_MEDIA_TYPE, "Send a JSON body";
    Unauthorized => "unauthorized", UNAUTHORIZED, "Authentication is required";
    OriginForbidden => "origin_forbidden", FORBIDDEN, "Requests from this origin are not accepted";
    LocalTransportRequired => "local_transport_required", FORBIDDEN, "This request needs an authenticated local connection";
    StorageLocked => "storage_locked", UNAUTHORIZED, "Sign in to access local sessions";
    StorageUnavailable => "storage_unavailable", SERVICE_UNAVAILABLE, "Local sessions are unavailable";
    StorageBusy => "storage_busy", SERVICE_UNAVAILABLE, "Local sessions are busy. Try again";
    StorageNewerSchema => "storage_newer_schema", SERVICE_UNAVAILABLE, "Ellmgate was updated, restart";
    StorageUnsupportedFilesystem => "storage_unsupported_filesystem", SERVICE_UNAVAILABLE, "Local sessions cannot be stored on a network drive";
    StorageFault => "storage_fault", SERVICE_UNAVAILABLE, "Local sessions are disabled after an integrity failure";
    SessionBusy => "session_busy", CONFLICT, "The session is running a turn in another Ellmgate window";
    SessionLeaseLost => "session_lease_lost", CONFLICT, "The session turn was taken over by another Ellmgate window";
    Conflict => "conflict", CONFLICT, "The record changed since it was read. Reload and try again";
    PolicyHold => "policy_hold", CONFLICT, "Your organisation's policy blocked this session repeatedly. Review what was blocked and acknowledge it before you continue.";
    SessionExpired => "session_expired", UNAUTHORIZED, "Your session has expired. Sign in again to continue.";
    ReauthenticationRequired => "reauthentication_required", UNAUTHORIZED, "Sign in again so your organisation's session limits can be applied.";
    SignInRequired => "sign_in_required", UNAUTHORIZED, "Sign in to open a terminal.";
    NotSignedIn => "not_signed_in", UNAUTHORIZED, "Sign in to continue";
    SignInUnverified => "sign_in_unverified", BAD_GATEWAY, "The sign-in could not be verified";
    SignInSettingsUnverified => "sign_in_settings_unverified", BAD_GATEWAY, "The admin console's sign-in settings could not be verified.";
    ClientApiUnsupported => "client_api_unsupported", CONFLICT, "Update the Ellmgate extension";
    EngineUpdateRequired => "engine_update_required", CONFLICT, "Update Ellmgate on this device";
    InternalError => "internal_error", INTERNAL_SERVER_ERROR, "Internal error";
    Forbidden => "forbidden", FORBIDDEN, "This request is not allowed";
    MethodNotAllowed => "method_not_allowed", METHOD_NOT_ALLOWED, "This method is not allowed here";
    PreconditionFailed => "precondition_failed", PRECONDITION_FAILED, "A precondition of the request was not met";
    Unprocessable => "unprocessable", UNPROCESSABLE_ENTITY, "The request could not be processed";
    RateLimited => "rate_limited", TOO_MANY_REQUESTS, "Too many requests. Try again later";
    UpstreamFailed => "upstream_failed", BAD_GATEWAY, "An upstream service failed";
    ServiceUnavailable => "service_unavailable", SERVICE_UNAVAILABLE, "The service is unavailable. Try again later";
    UpstreamTimeout => "upstream_timeout", GATEWAY_TIMEOUT, "An upstream service did not answer in time";
    AllowAlwaysNotPermitted => "allow_always_not_permitted", CONFLICT, "Your administrator requires approval every time";
    ApprovalNotPending => "approval_not_pending", NOT_FOUND, "The approval request is no longer pending";
    QuestionNotPending => "question_not_pending", NOT_FOUND, "The question is no longer pending";
    TurnInProgress => "turn_in_progress", CONFLICT, "A turn is already running in this session";
    IdempotencyKeyReused => "idempotency_key_reused", CONFLICT, "That Idempotency-Key was already used for a different request";
    IdempotencyKeyInProgress => "idempotency_key_in_progress", CONFLICT, "A request with that Idempotency-Key is still running. Try again";
    CheckpointUnavailable => "checkpoint_unavailable", UNPROCESSABLE_ENTITY, "This workspace cannot be checkpointed";
    ConfigPending => "config_pending", SERVICE_UNAVAILABLE, "Waiting for configuration from your administrator";
    ConfigOfflineExpired => "config_offline_expired", SERVICE_UNAVAILABLE, "Reconnect to your organisation to keep working";
    DeviceKeyUnavailable => "device_key_unavailable", SERVICE_UNAVAILABLE, "The device key is unavailable";
    ModelNotAvailable => "model_not_available", CONFLICT, "That model is not available";
    AgentNotAvailable => "agent_not_available", CONFLICT, "That agent is not available";
    EffortNotPermitted => "effort_not_permitted", CONFLICT, "That reasoning effort is not permitted";
    TurnFailed => "turn_failed", UNPROCESSABLE_ENTITY, "The turn could not run";
    CommandNotFound => "command_not_found", UNPROCESSABLE_ENTITY, "That command is not available";
    RevertFailed => "revert_failed", INTERNAL_SERVER_ERROR, "The revert failed and the working tree was restored to its state before the revert";
    DlpBlocked => "dlp_blocked", UNPROCESSABLE_ENTITY, "Your organisation's data policy blocked this message";
    WorktreeFailed => "worktree_failed", CONFLICT, "The worktree operation failed";
    MemoryDisabled => "memory_disabled", FORBIDDEN, "Memory is disabled by your administrator";
    ImprovementUnavailable => "improvement_unavailable", CONFLICT, "The improvement loop is not available for this session";
    SessionExportsDisabled => "session_exports_disabled", FORBIDDEN, "Session exports are disabled by your administrator";
    PurposeNotAllowed => "purpose_not_allowed", FORBIDDEN, "Your administrator does not allow that purpose";
    PreviewExpired => "preview_expired", GONE, "The preview has expired. Preview the export again.";
    PreviewFailed => "preview_failed", INTERNAL_SERVER_ERROR, "The export preview could not be built";
    BundleTooLarge => "bundle_too_large", PAYLOAD_TOO_LARGE, "The export is larger than your administrator allows";
    McpServerUnknown => "mcp_server_unknown", NOT_FOUND, "No MCP server of that name is offered to you";
    ConsoleInvalidResponse => "console_invalid_response", BAD_GATEWAY, "The admin console sent an unexpected response.";
    ConsoleMisconfigured => "console_misconfigured", BAD_GATEWAY, "The admin console is misconfigured.";
    ConsoleMismatch => "console_mismatch", CONFLICT, "The admin console does not match this enrolment.";
    ConsoleResponseTooLarge => "console_response_too_large", BAD_GATEWAY, "The admin console response was too large.";
    ConsoleUnavailable => "console_unavailable", SERVICE_UNAVAILABLE, "The admin console could not be reached.";
    DeploymentMismatch => "deployment_mismatch", CONFLICT, "The deployment does not match this enrolment.";
    DeviceNotRecognised => "device_not_recognised", CONFLICT, "The admin console does not recognise this device's enrolment.";
    IdentityChanged => "identity_changed", CONFLICT, "Restart the local engine to change account.";
    ConsoleNotConfigured => "console_not_configured", CONFLICT, "No admin console is configured for this device.";
    ConfigUnverified => "config_unverified", BAD_GATEWAY, "The managed configuration could not be verified.";
    MachinePolicyInvalid => "machine_policy_invalid", CONFLICT, "The machine enrolment policy on this device cannot be used.";
    ElevationRequired => "elevation_required", FORBIDDEN, "This change needs administrator rights on this device.";
    EnrolledDeviceRequired => "enrolled_device_required", FORBIDDEN, "This device must be enrolled first.";
    EnrolledConsoleMismatch => "enrolled_console_mismatch", CONFLICT, "This device is enrolled with a different admin console than the one it is set to use.";
    TrustStoreSetAside => "trust_store_set_aside", FORBIDDEN, "This device's trust data was set aside, so the admin console is not trusted until this device is enrolled with it again.";
    EnrollmentRefused => "enrollment_refused", UNPROCESSABLE_ENTITY, "The admin console refused the enrolment.";
    EnrollmentRevoked => "enrollment_revoked", FORBIDDEN, "This device's enrolment was revoked.";
    EnrollmentStateUnavailable => "enrollment_state_unavailable", SERVICE_UNAVAILABLE, "The enrolment state is unavailable.";
    EnrollmentUnverified => "enrollment_unverified", BAD_GATEWAY, "The enrolment could not be verified.";
    FingerprintMismatch => "fingerprint_mismatch", CONFLICT, "The deployment fingerprint does not match.";
    InsecureConsole => "insecure_console", BAD_REQUEST, "The admin console address must use HTTPS.";
    InvalidToken => "invalid_token", BAD_REQUEST, "The enrolment token is not valid.";
    NoPendingEnrollment => "no_pending_enrollment", CONFLICT, "There is no pending enrolment.";
    PolicyMismatch => "policy_mismatch", CONFLICT, "The machine policy does not match this enrolment.";
    UnenrollForbidden => "unenroll_forbidden", FORBIDDEN, "This enrolment cannot be removed here.";
    UserEnrollmentDisabled => "user_enrollment_disabled", FORBIDDEN, "User enrolment is disabled on this device.";
    McpAuthorizationDenied => "mcp_authorization_denied", FORBIDDEN, "MCP authorization was denied";
    McpAuthorizationExpired => "mcp_authorization_expired", BAD_GATEWAY, "MCP authorization expired";
    McpAuthorizationNotFound => "mcp_authorization_not_found", NOT_FOUND, "No MCP authorization with that id is known";
    McpAuthorizationProviderUnavailable => "mcp_authorization_provider_unavailable", BAD_GATEWAY, "The MCP authorization provider is unavailable";
    McpAuthorizationRateLimited => "mcp_authorization_rate_limited", TOO_MANY_REQUESTS, "Too many MCP authorization attempts";
    McpAuthorizationRejected => "mcp_authorization_rejected", BAD_GATEWAY, "MCP authorization was rejected";
    McpAuthorizationUnavailable => "mcp_authorization_unavailable", SERVICE_UNAVAILABLE, "MCP authorization is unavailable";
    McpAuthorizationUnconfigured => "mcp_authorization_unconfigured", NOT_FOUND, "MCP authorization is not configured";
    McpAuthorizationUnusable => "mcp_authorization_unusable", BAD_GATEWAY, "The MCP authorization response was unusable";
    McpCredentialNotFound => "mcp_credential_not_found", NOT_FOUND, "No credential is stored for this MCP server";
    McpGatewayUnauthenticated => "mcp_gateway_unauthenticated", UNAUTHORIZED, "Sign in to use MCP servers";
    McpGatewayUnreachable => "mcp_gateway_unreachable", SERVICE_UNAVAILABLE, "The MCP gateway could not be reached";
    McpPolicyStale => "mcp_policy_stale", SERVICE_UNAVAILABLE, "The MCP policy is out of date";
    McpRevocationDenied => "mcp_revocation_denied", FORBIDDEN, "The credential could not be revoked";
    McpRevocationRateLimited => "mcp_revocation_rate_limited", TOO_MANY_REQUESTS, "Too many revocation attempts";
    McpRevocationRejected => "mcp_revocation_rejected", BAD_GATEWAY, "The revocation was rejected";
    McpRevocationUnavailable => "mcp_revocation_unavailable", SERVICE_UNAVAILABLE, "Revocation is unavailable";
    McpRevocationUnusable => "mcp_revocation_unusable", BAD_GATEWAY, "The revocation response was unusable";
    McpServerNotPending => "mcp_server_not_pending", CONFLICT, "The MCP server is not waiting for authorization";
    McpServerUnidentified => "mcp_server_unidentified", CONFLICT, "The MCP server could not be identified";
}

impl ErrorCode {
    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL
            .iter()
            .copied()
            .find(|known| known.as_str() == code)
    }

    pub fn for_status(status: StatusCode) -> Self {
        match status {
            StatusCode::UNAUTHORIZED => Self::Unauthorized,
            StatusCode::FORBIDDEN => Self::Forbidden,
            StatusCode::NOT_FOUND => Self::NotFound,
            StatusCode::METHOD_NOT_ALLOWED => Self::MethodNotAllowed,
            StatusCode::CONFLICT => Self::Conflict,
            StatusCode::PRECONDITION_FAILED => Self::PreconditionFailed,
            StatusCode::PAYLOAD_TOO_LARGE => Self::PayloadTooLarge,
            StatusCode::UNSUPPORTED_MEDIA_TYPE => Self::UnsupportedMediaType,
            StatusCode::UNPROCESSABLE_ENTITY => Self::Unprocessable,
            StatusCode::TOO_MANY_REQUESTS => Self::RateLimited,
            StatusCode::BAD_GATEWAY => Self::UpstreamFailed,
            StatusCode::SERVICE_UNAVAILABLE => Self::ServiceUnavailable,
            StatusCode::GATEWAY_TIMEOUT => Self::UpstreamTimeout,
            status if status.is_client_error() => Self::InvalidRequest,
            _ => Self::InternalError,
        }
    }

    pub(crate) fn of_repository(error: &RepoError) -> Self {
        match error {
            RepoError::Locked => Self::StorageLocked,
            RepoError::Unavailable => Self::StorageUnavailable,
            RepoError::InvalidRecord(_) => Self::InvalidRequest,
            RepoError::Store(store) => Self::of_store(store),
        }
    }

    fn of_store(error: &StoreError) -> Self {
        match error {
            StoreError::SessionBusy => Self::SessionBusy,
            StoreError::LeaseLost => Self::SessionLeaseLost,
            StoreError::Conflict => Self::Conflict,
            StoreError::NotFound => Self::NotFound,
            StoreError::InvalidInput(_) | StoreError::Constraint => Self::InvalidRequest,
            StoreError::Busy => Self::StorageBusy,
            StoreError::NewerSchema { .. } => Self::StorageNewerSchema,
            StoreError::UnsupportedFilesystem { .. } => Self::StorageUnsupportedFilesystem,
            StoreError::StoreIdMismatch | StoreError::Corrupt | StoreError::Faulted { .. } => {
                Self::StorageFault
            }
            StoreError::Io(_) | StoreError::Sqlite(_) => Self::StorageUnavailable,
        }
    }
}
