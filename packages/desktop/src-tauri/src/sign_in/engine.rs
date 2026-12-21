use ellmgate_engine_api::Data;
use ellmgate_engine_api::enrollment::{SignInCredential, SignInEndReason, SignInStatus};
use tauri::AppHandle;

use crate::enrollment::{engine_client, ready_endpoint};

use super::SignInFailure;

const SIGN_IN_PATH: &str = "/api/v1/sign-in";
const MAX_REFUSAL_BYTES: usize = 16 * 1024;

pub(crate) fn hand_off_body(
    bearer: &str,
    interactive: bool,
    authenticated_at_secs: Option<u64>,
) -> SignInCredential {
    SignInCredential {
        bearer: bearer.to_string(),
        agent_type: Some(ellmgate_engine_api::enrollment::AgentType::Desktop),
        agent_version: Some(ellmgate_product_version::current().to_string()),
        interactive: interactive.then_some(true),
        authenticated_at: authenticated_at_secs.map(|seconds| {
            ellmgate_engine_api::Timestamp::from_millis(seconds.saturating_mul(1000))
        }),
    }
}

pub(crate) fn sign_out_path(end_reason: Option<SignInEndReason>) -> String {
    match end_reason {
        None => String::from(SIGN_IN_PATH),
        Some(SignInEndReason::SignedOut) => format!("{SIGN_IN_PATH}?endReason=signed_out"),
        Some(SignInEndReason::IdpRefused) => format!("{SIGN_IN_PATH}?endReason=idp_refused"),
    }
}

fn refusal_code(body: &str) -> String {
    ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())
        .map(|reply| reply.error.code)
        .unwrap_or_default()
}

pub(crate) fn refusal(status: u16, body: &str) -> SignInFailure {
    let code = refusal_code(body);
    sign_in_refusal(status, &code)
        .or_else(|| super::console_refusal::console_refusal(&code))
        .unwrap_or(match status {
            409 => SignInFailure::IdentityChanged,
            502 | 503 => SignInFailure::Unreachable,
            _ => SignInFailure::EngineUnavailable,
        })
}

fn sign_in_refusal(status: u16, code: &str) -> Option<SignInFailure> {
    Some(match (status, code) {
        (_, "client_api_unsupported" | "engine_update_required") => {
            SignInFailure::EngineUnavailable
        }
        (401, "reauthentication_required") => SignInFailure::ReauthenticationRequired,
        (401, "session_expired") => SignInFailure::SessionExpired,
        (401, _) => SignInFailure::SignInRejected,
        (403, "enrollment_revoked") => SignInFailure::EnrollmentRevoked,
        (403, "enrolled_device_required") => SignInFailure::EnrolledDeviceRequired,
        (409, "deployment_mismatch") => SignInFailure::DeploymentMismatch,
        (409, "device_not_recognised") => SignInFailure::DeviceNotRecognised,
        _ => return None,
    })
}

async fn send(
    app: &AppHandle,
    method: reqwest::Method,
    path: &str,
    body: Vec<u8>,
) -> Result<(), SignInFailure> {
    let expected = if method == reqwest::Method::PUT {
        200
    } else {
        204
    };
    let endpoint = ready_endpoint(app)
        .await
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let client = engine_client().map_err(|_| SignInFailure::EngineUnavailable)?;
    let request = endpoint
        .request(&client, method, path)
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let request = if body.is_empty() {
        request
    } else {
        request
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body)
    };
    let response = request
        .send()
        .await
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let status = response.status().as_u16();
    if status == expected && expected == 204 {
        return Ok(());
    }
    if status == expected {
        let body = crate::remote_url::read_capped(response, MAX_REFUSAL_BYTES)
            .await
            .map_err(|_| SignInFailure::EngineUnavailable)?;
        return serde_json::from_str::<Data<SignInStatus>>(&body)
            .map(|_| ())
            .map_err(|_| SignInFailure::EngineUnavailable);
    }
    let text = crate::remote_url::read_capped(response, MAX_REFUSAL_BYTES)
        .await
        .unwrap_or_default();
    Err(refusal(status, &text))
}

pub(crate) async fn hand_off(
    app: &AppHandle,
    bearer: &str,
    interactive: bool,
    authenticated_at_secs: Option<u64>,
) -> Result<(), SignInFailure> {
    let body = serde_json::to_vec(&hand_off_body(bearer, interactive, authenticated_at_secs))
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let outcome = send(app, reqwest::Method::PUT, SIGN_IN_PATH, body).await;
    if outcome == Err(SignInFailure::IdentityChanged) {
        crate::startup::stop_engine(app);
    }
    outcome
}

pub(crate) async fn sign_out(
    app: &AppHandle,
    end_reason: Option<SignInEndReason>,
) -> Result<(), SignInFailure> {
    send(
        app,
        reqwest::Method::DELETE,
        &sign_out_path(end_reason),
        Vec::new(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hand_off_names_the_desktop_and_marks_only_interactive_sign_ins() {
        let interactive = serde_json::to_value(hand_off_body("a.b.c", true, Some(1_794_879_000)))
            .unwrap_or_default();
        assert_eq!(interactive["bearer"], "a.b.c");
        assert_eq!(interactive["agentType"], "desktop");
        assert_eq!(interactive["interactive"], true);
        let background =
            serde_json::to_value(hand_off_body("a.b.c", false, None)).unwrap_or_default();
        assert!(background.get("interactive").is_none());
        assert!(
            interactive["authenticatedAt"]
                .as_str()
                .is_some_and(|text| text.starts_with("2026-11-17T01:30:00"))
        );
        assert!(background.get("authenticatedAt").is_none());
    }

    #[test]
    fn the_sign_out_names_only_the_reason_in_the_query() {
        assert_eq!(sign_out_path(None), "/api/v1/sign-in");
        assert_eq!(
            sign_out_path(Some(SignInEndReason::IdpRefused)),
            "/api/v1/sign-in?endReason=idp_refused"
        );
        assert_eq!(
            sign_out_path(Some(SignInEndReason::SignedOut)),
            "/api/v1/sign-in?endReason=signed_out"
        );
    }

    #[test]
    fn a_handshake_refusal_is_not_read_as_an_identity_change() {
        let body = r#"{"error":{"code":"engine_update_required","message":"x","status":409}}"#;
        assert_eq!(refusal(409, body), SignInFailure::EngineUnavailable);
    }

    #[test]
    fn engine_refusals_map_to_typed_failures() {
        let envelope = |code: &str, status: u16| {
            format!(r#"{{"error":{{"code":"{code}","message":"x","status":{status}}}}}"#)
        };
        for (status, code, expected) in [
            (
                401,
                "reauthentication_required",
                SignInFailure::ReauthenticationRequired,
            ),
            (401, "session_expired", SignInFailure::SessionExpired),
            (401, "unauthorized", SignInFailure::SignInRejected),
            (403, "enrollment_revoked", SignInFailure::EnrollmentRevoked),
            (
                403,
                "enrolled_device_required",
                SignInFailure::EnrolledDeviceRequired,
            ),
            (
                409,
                "deployment_mismatch",
                SignInFailure::DeploymentMismatch,
            ),
            (
                409,
                "device_not_recognised",
                SignInFailure::DeviceNotRecognised,
            ),
            (409, "identity_changed", SignInFailure::IdentityChanged),
            (
                502,
                "console_misconfigured",
                SignInFailure::ConsoleMisconfigured,
            ),
            (400, "insecure_console", SignInFailure::InsecureConsole),
            (409, "console_mismatch", SignInFailure::ConsoleMismatch),
            (
                403,
                "trust_store_set_aside",
                SignInFailure::TrustStoreSetAside,
            ),
            (
                409,
                "enrolled_console_mismatch",
                SignInFailure::EnrolledConsoleMismatch,
            ),
            (
                502,
                "console_invalid_response",
                SignInFailure::ConsoleInvalidResponse,
            ),
            (502, "sign_in_unverified", SignInFailure::UntrustedConsole),
            (502, "upstream_failed", SignInFailure::Unreachable),
            (503, "console_unavailable", SignInFailure::Unreachable),
            (500, "internal_error", SignInFailure::EngineUnavailable),
        ] {
            assert_eq!(refusal(status, &envelope(code, status)), expected, "{code}");
        }
        assert_eq!(refusal(401, "Unauthorized"), SignInFailure::SignInRejected);
    }
}
