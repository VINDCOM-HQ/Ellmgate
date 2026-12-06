use super::SignInFailure;

pub(crate) fn console_refusal(code: &str) -> Option<SignInFailure> {
    match code {
        "console_misconfigured" => Some(SignInFailure::ConsoleMisconfigured),
        "insecure_console" => Some(SignInFailure::InsecureConsole),
        "console_mismatch" => Some(SignInFailure::ConsoleMismatch),
        "console_invalid_response" | "console_response_too_large" => {
            Some(SignInFailure::ConsoleInvalidResponse)
        }
        "sign_in_unverified" | "sign_in_settings_unverified" => {
            Some(SignInFailure::UntrustedConsole)
        }
        "console_unavailable" | "upstream_failed" => Some(SignInFailure::Unreachable),
        "console_not_configured" => Some(SignInFailure::NoConsole),
        "trust_store_set_aside" => Some(SignInFailure::TrustStoreSetAside),
        "enrolled_console_mismatch" => Some(SignInFailure::EnrolledConsoleMismatch),
        "machine_policy_invalid" => Some(SignInFailure::MachinePolicyInvalid),
        "enrollment_state_unavailable" => Some(SignInFailure::KeystoreUnavailable),
        _ => None,
    }
}
