use std::time::Duration;

use ellmgate_engine_api::JsonObject;
use ellmgate_engine_api::errors::{ErrorResponse, is_error_code};
use serde_json::{Value, json};

pub const PROVIDER_TIMEOUT_CODE: &str = "provider_timeout";
pub const PROVIDER_UNAVAILABLE_CODE: &str = "provider_unavailable";
pub const TOKEN_EXPIRED_CODE: &str = "token_expired";
pub const TOKEN_UNTRUSTED_CODE: &str = "token_untrusted";
pub const DEVICE_PROOF_INVALID_CODE: &str = "device_proof_invalid";
pub const CONTENT_POLICY_BLOCKED_CODE: &str = "content_policy_blocked";
pub const BUDGET_EXCEEDED_CODE: &str = "budget_exceeded";
pub const RATE_LIMITED_CODE: &str = "rate_limited";
pub const USER_DISABLED_CODE: &str = "user_disabled";

pub const BUDGET_EXCEEDED_MESSAGE: &str = "Your organisation's budget for this period has been used up. Ask your administrator to raise it.";
pub const RATE_LIMITED_MESSAGE: &str =
    "Your organisation's rate limit was reached. Wait a minute, then try again.";
pub const USER_DISABLED_MESSAGE: &str =
    "Your account has been disabled by your organisation. Ask your administrator to re-enable it.";

pub const PROVIDER_TIMEOUT_MESSAGE: &str =
    "The AI provider did not respond in time. Please try again, or choose a different model.";
pub const PROVIDER_UNAVAILABLE_MESSAGE: &str =
    "The AI provider is temporarily unavailable. Please try again shortly.";
pub const CONTENT_POLICY_BLOCKED_MESSAGE: &str =
    "Your organisation's content policy blocked this prompt. Change the prompt and try again.";
pub const GATEWAY_NO_RESPONSE_MESSAGE: &str =
    "The gateway did not respond in time. Check your connection and try again.";
pub const GATEWAY_STALLED_MESSAGE: &str =
    "The response stopped arriving from the gateway. Please try again.";
pub const GATEWAY_CONNECTION_LOST_MESSAGE: &str =
    "Lost the connection to the gateway. Check your connection and try again.";
pub const GATEWAY_TRUNCATED_MESSAGE: &str =
    "The reply from the gateway ended before the turn finished. Please try again.";
pub const SESSION_EXPIRED_MESSAGE: &str = "Your session has expired. Sign in again to continue.";
pub const SIGN_IN_UNTRUSTED_MESSAGE: &str = "The gateway could not verify your sign-in, so signing in again will not help. Ask your administrator to check the gateway's sign-in settings.";

pub const DEVICE_PROOF_INVALID_MESSAGE: &str = "The gateway could not verify this device's proof of its key. Try again; if it keeps happening, restart the app or ask your administrator.";

pub const GATEWAY_REQUEST_FAILED_MESSAGE: &str =
    "The gateway could not complete the request. Please try again.";
pub const GATEWAY_REQUEST_FAILED_ERROR_NAME: &str = "ProviderRequestFailed";

#[must_use]
pub fn request_failed(status: reqwest::StatusCode) -> serde_json::Value {
    serde_json::json!({
        "name": GATEWAY_REQUEST_FAILED_ERROR_NAME,
        "data": {
            "message": GATEWAY_REQUEST_FAILED_MESSAGE,
            "statusCode": status.as_u16(),
        },
    })
}

pub const SESSION_EXPIRED_ERROR_NAME: &str = "ProviderAuthFailed";
pub const SIGN_IN_UNTRUSTED_ERROR_NAME: &str = "GatewayTrustError";
pub const DEVICE_PROOF_INVALID_ERROR_NAME: &str = "GatewayDeviceProofError";

const DEFAULT_RESPONSE_TIMEOUT: Duration = Duration::from_secs(330);
const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(330);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthRejection {
    Expired,
    Untrusted,
    DeviceProof,
    Unspecified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamLimits {
    pub response: Duration,
    pub idle: Duration,
}

impl Default for StreamLimits {
    fn default() -> Self {
        Self {
            response: DEFAULT_RESPONSE_TIMEOUT,
            idle: DEFAULT_IDLE_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GatewayRefusal {
    code: Option<String>,
    error: Option<ErrorResponse>,
}

impl GatewayRefusal {
    #[must_use]
    pub fn parse(header_code: Option<&str>, body: &[u8]) -> Self {
        let error = ErrorResponse::decode(body);
        let code = header_code
            .map(str::trim)
            .filter(|code| is_error_code(code))
            .map(str::to_string)
            .or_else(|| error.as_ref().map(|error| error.error.code.clone()));
        Self { code, error }
    }

    #[must_use]
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    #[must_use]
    pub fn details(&self) -> Option<&JsonObject> {
        self.error.as_ref()?.error.details.as_ref()
    }
}

pub fn auth_rejection(code: Option<&str>) -> AuthRejection {
    match code {
        Some(TOKEN_EXPIRED_CODE) => AuthRejection::Expired,
        Some(TOKEN_UNTRUSTED_CODE) => AuthRejection::Untrusted,
        Some(DEVICE_PROOF_INVALID_CODE) => AuthRejection::DeviceProof,
        _ => AuthRejection::Unspecified,
    }
}

pub const ATTACHMENTS_DISABLED_MESSAGE: &str =
    "Your organisation does not allow attachments. Remove the attachment and try again.";
pub const ATTACHMENT_LIMIT_MESSAGE: &str = "The attachments are larger, or more numerous, than your organisation's attachment policy allows.";
pub const ATTACHMENT_TYPE_MESSAGE: &str =
    "Your organisation's attachment policy does not allow this file type.";
pub const MODEL_IMAGE_INPUT_MESSAGE: &str =
    "This model does not accept images. Choose a model that does, or remove the image.";
pub const MODEL_PDF_INPUT_MESSAGE: &str =
    "This model does not accept PDF files. Choose a model that does, or remove the PDF.";
pub const ATTACHMENT_INFECTED_MESSAGE: &str = "The attachment scanner rejected this attachment.";
pub const ATTACHMENT_SCANNER_MESSAGE: &str =
    "The attachment could not be checked, so it was not sent. Try again shortly.";

fn attachment_message(code: &str) -> Option<&'static str> {
    match code {
        "attachments_disabled" => Some(ATTACHMENTS_DISABLED_MESSAGE),
        "attachment_limit_exceeded" => Some(ATTACHMENT_LIMIT_MESSAGE),
        "attachment_type_not_allowed" => Some(ATTACHMENT_TYPE_MESSAGE),
        "model_image_input_unsupported" => Some(MODEL_IMAGE_INPUT_MESSAGE),
        "model_pdf_input_unsupported" => Some(MODEL_PDF_INPUT_MESSAGE),
        "attachment_infected" => Some(ATTACHMENT_INFECTED_MESSAGE),
        "attachment_scanner_unavailable" | "attachment_scanner_failed" => {
            Some(ATTACHMENT_SCANNER_MESSAGE)
        }
        _ => None,
    }
}

#[must_use]
pub fn attachment_refusal(code: Option<&str>) -> Option<crate::gateway::GatewayFailure> {
    attachment_message(code?.trim()).map(|message| {
        crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::AttachmentRefused,
            message,
        )
    })
}

pub fn coded_message(code: Option<&str>) -> Option<&'static str> {
    match code {
        Some(PROVIDER_TIMEOUT_CODE) => Some(PROVIDER_TIMEOUT_MESSAGE),
        Some(PROVIDER_UNAVAILABLE_CODE) => Some(PROVIDER_UNAVAILABLE_MESSAGE),
        Some(CONTENT_POLICY_BLOCKED_CODE) => Some(CONTENT_POLICY_BLOCKED_MESSAGE),
        Some(BUDGET_EXCEEDED_CODE) => Some(BUDGET_EXCEEDED_MESSAGE),
        Some(RATE_LIMITED_CODE) => Some(RATE_LIMITED_MESSAGE),
        Some(USER_DISABLED_CODE) => Some(USER_DISABLED_MESSAGE),
        _ => None,
    }
}

#[must_use]
pub fn coded_failure(code: Option<&str>) -> Option<crate::gateway::GatewayFailure> {
    let message = coded_message(code)?;
    let code = ellmgate_engine_api::turn_error::TurnErrorCode::parse(code?)?;
    Some(crate::gateway::GatewayFailure::new(code, message))
}

pub fn auth_error(rejection: AuthRejection) -> Value {
    let (name, message) = match rejection {
        AuthRejection::Untrusted => (SIGN_IN_UNTRUSTED_ERROR_NAME, SIGN_IN_UNTRUSTED_MESSAGE),
        AuthRejection::DeviceProof => (
            DEVICE_PROOF_INVALID_ERROR_NAME,
            DEVICE_PROOF_INVALID_MESSAGE,
        ),
        AuthRejection::Expired | AuthRejection::Unspecified => {
            (SESSION_EXPIRED_ERROR_NAME, SESSION_EXPIRED_MESSAGE)
        }
    };
    let code = match rejection {
        AuthRejection::Untrusted => "sign_in_untrusted",
        AuthRejection::DeviceProof => "device_proof_invalid",
        AuthRejection::Expired | AuthRejection::Unspecified => "session_expired",
    };
    json!({ "name": name, "data": { "message": message, "code": code } })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code_of(header: Option<&str>, body: &str) -> Option<String> {
        GatewayRefusal::parse(header, body.as_bytes())
            .code()
            .map(str::to_string)
    }

    #[test]
    fn the_header_code_wins_over_the_body() {
        assert_eq!(
            code_of(
                Some("provider_timeout"),
                r#"{"error":{"code":"other","message":"x","status":400}}"#
            )
            .as_deref(),
            Some("provider_timeout")
        );
    }

    #[test]
    fn a_code_is_read_from_the_house_envelope() {
        assert_eq!(
            code_of(
                None,
                r#"{"error":{"code":"token_expired","message":"unauthenticated","status":401}}"#
            )
            .as_deref(),
            Some("token_expired")
        );
        assert_eq!(
            code_of(
                None,
                r#"{"error":{"code":"token_untrusted","message":"x","status":401}}"#
            )
            .as_deref(),
            Some("token_untrusted")
        );
        assert_eq!(code_of(Some("  "), "not json"), None);
    }

    #[test]
    fn a_body_that_is_not_the_house_envelope_carries_no_code_or_details() {
        for body in [
            r#"{"code":"quota_exceeded"}"#,
            r#"{"error":{"code":"quota_exceeded","message":"x"}}"#,
            r#"{"error":{"code":"quota_exceeded","type":"insufficient_quota","message":"x","status":403}}"#,
            r#"{"error":"Token limit exceeded"}"#,
        ] {
            let refusal = GatewayRefusal::parse(None, body.as_bytes());
            assert_eq!(refusal.code(), None, "{body}");
            assert_eq!(refusal.details(), None, "{body}");
        }
    }

    #[test]
    fn the_details_come_from_the_house_envelope() {
        let refusal = GatewayRefusal::parse(
            Some("quota_exceeded"),
            br#"{"error":{"code":"quota_exceeded","message":"Usage limit reached","status":429,"details":{"limit":{"name":null,"kind":"cost","blockedUntil":null}}}}"#,
        );
        assert_eq!(refusal.code(), Some("quota_exceeded"));
        assert_eq!(
            refusal
                .details()
                .map(|details| details.contains_key("limit")),
            Some(true)
        );
    }

    #[test]
    fn auth_codes_map_to_a_rejection_and_anything_else_is_unspecified() {
        assert_eq!(
            auth_rejection(Some("token_expired")),
            AuthRejection::Expired
        );
        assert_eq!(
            auth_rejection(Some("token_untrusted")),
            AuthRejection::Untrusted
        );
        assert_eq!(
            auth_rejection(Some("device_proof_invalid")),
            AuthRejection::DeviceProof
        );
        assert_eq!(auth_rejection(Some("whatever")), AuthRejection::Unspecified);
        assert_eq!(auth_rejection(None), AuthRejection::Unspecified);
    }

    #[test]
    fn an_untrusted_sign_in_never_tells_the_user_to_sign_in_again() {
        let error = auth_error(AuthRejection::Untrusted);
        assert_eq!(error["name"], SIGN_IN_UNTRUSTED_ERROR_NAME);
        assert_ne!(error["name"], SESSION_EXPIRED_ERROR_NAME);
        assert_eq!(error["data"]["message"], SIGN_IN_UNTRUSTED_MESSAGE);
    }

    #[test]
    fn a_refused_device_proof_never_tells_the_user_their_session_expired() {
        let error = auth_error(AuthRejection::DeviceProof);
        assert_eq!(error["name"], DEVICE_PROOF_INVALID_ERROR_NAME);
        assert_eq!(error["data"]["message"], DEVICE_PROOF_INVALID_MESSAGE);
        assert_ne!(error["data"]["message"], SESSION_EXPIRED_MESSAGE);
    }

    #[test]
    fn an_expired_or_unexplained_401_keeps_the_sign_in_again_prompt() {
        for rejection in [AuthRejection::Expired, AuthRejection::Unspecified] {
            let error = auth_error(rejection);
            assert_eq!(error["name"], SESSION_EXPIRED_ERROR_NAME);
            assert_eq!(error["data"]["message"], SESSION_EXPIRED_MESSAGE);
        }
    }

    #[test]
    fn only_known_provider_codes_get_a_friendly_message() {
        assert_eq!(
            coded_message(Some("provider_timeout")),
            Some(PROVIDER_TIMEOUT_MESSAGE)
        );
        assert_eq!(
            coded_message(Some("provider_unavailable")),
            Some(PROVIDER_UNAVAILABLE_MESSAGE)
        );
        assert_eq!(coded_message(Some("something_internal")), None);
        assert_eq!(coded_message(None), None);
    }

    #[test]
    fn the_engine_waits_longer_than_the_gateway_so_the_gateway_explains_first() {
        let limits = StreamLimits::default();
        assert!(limits.response > Duration::from_secs(300));
        assert!(limits.idle > Duration::from_secs(300));
    }

    #[test]
    fn a_content_policy_refusal_gets_the_engine_s_own_fixed_text() {
        assert_eq!(
            coded_message(Some(CONTENT_POLICY_BLOCKED_CODE)),
            Some(CONTENT_POLICY_BLOCKED_MESSAGE)
        );
        assert_eq!(coded_message(Some("forbidden")), None);
    }
}
