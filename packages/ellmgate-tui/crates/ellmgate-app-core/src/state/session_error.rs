use ellmgate_engine_api::message::{TurnError, TurnErrorCode};

use crate::untrusted_text::plain_text;

pub(crate) const ACCOUNT_SUSPENDED_MESSAGE: &str =
    "Your account has been suspended by your organisation.";
const QUOTA_EXCEEDED_MESSAGE: &str = "You have reached a usage limit set by your organisation. Wait for it to reset, or ask your administrator to raise it.";
const RATE_LIMITED_MESSAGE: &str =
    "Your organisation's rate limit was reached. Wait a minute, then try again.";
const BUDGET_EXCEEDED_MESSAGE: &str = "Your organisation's budget for this period has been used up. Ask your administrator to raise it.";
const MODEL_NOT_AVAILABLE_MESSAGE: &str =
    "Your organisation does not allow this model for you. Choose another model.";
const TOOL_DENIED_MESSAGE: &str = "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it.";
const DLP_BLOCKED_MESSAGE: &str = "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.";
const CONTENT_POLICY_BLOCKED_MESSAGE: &str =
    "Your organisation's content policy blocked this prompt. Change the prompt and try again.";
const GENERIC_MESSAGE: &str = "The agent reported an error.";
const MAX_MESSAGE_CHARS: usize = 500;

pub(crate) fn is_account_suspended(error: &TurnError) -> bool {
    error.code == TurnErrorCode::AccountSuspended
}

const fn fallback_text(code: TurnErrorCode) -> &'static str {
    match code {
        TurnErrorCode::AccountSuspended => ACCOUNT_SUSPENDED_MESSAGE,
        TurnErrorCode::QuotaExceeded => QUOTA_EXCEEDED_MESSAGE,
        TurnErrorCode::RateLimited => RATE_LIMITED_MESSAGE,
        TurnErrorCode::BudgetExceeded => BUDGET_EXCEEDED_MESSAGE,
        TurnErrorCode::ModelNotAvailable => MODEL_NOT_AVAILABLE_MESSAGE,
        TurnErrorCode::ToolDenied => TOOL_DENIED_MESSAGE,
        TurnErrorCode::DlpBlocked => DLP_BLOCKED_MESSAGE,
        TurnErrorCode::ContentPolicyBlocked => CONTENT_POLICY_BLOCKED_MESSAGE,
        _ => GENERIC_MESSAGE,
    }
}

pub(crate) fn session_error_text(error: &TurnError) -> String {
    plain_text(&error.message, MAX_MESSAGE_CHARS)
        .unwrap_or_else(|| fallback_text(error.code).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn_error(code: TurnErrorCode, message: &str) -> TurnError {
        TurnError {
            code,
            message: message.to_string(),
            retryable: None,
            details: None,
        }
    }

    #[test]
    fn a_suspension_uses_its_message() {
        let error = turn_error(TurnErrorCode::AccountSuspended, ACCOUNT_SUSPENDED_MESSAGE);
        assert!(is_account_suspended(&error));
        assert_eq!(session_error_text(&error), ACCOUNT_SUSPENDED_MESSAGE);
    }

    #[test]
    fn an_empty_message_falls_back_to_the_fixed_text_for_its_code() {
        assert_eq!(
            session_error_text(&turn_error(TurnErrorCode::AccountSuspended, " ")),
            ACCOUNT_SUSPENDED_MESSAGE
        );
        assert_eq!(
            session_error_text(&turn_error(TurnErrorCode::QuotaExceeded, "")),
            QUOTA_EXCEEDED_MESSAGE
        );
        assert_eq!(
            session_error_text(&turn_error(TurnErrorCode::TurnFailed, "")),
            GENERIC_MESSAGE
        );
        assert_eq!(
            session_error_text(&turn_error(TurnErrorCode::TurnFailed, "boom")),
            "boom"
        );
        assert!(!is_account_suspended(&turn_error(
            TurnErrorCode::TurnFailed,
            "boom"
        )));
    }

    #[test]
    fn every_policy_refusal_has_its_own_fallback_naming_the_organisation() {
        for code in [
            TurnErrorCode::QuotaExceeded,
            TurnErrorCode::RateLimited,
            TurnErrorCode::BudgetExceeded,
            TurnErrorCode::ModelNotAvailable,
            TurnErrorCode::ToolDenied,
            TurnErrorCode::DlpBlocked,
            TurnErrorCode::ContentPolicyBlocked,
        ] {
            let text = session_error_text(&turn_error(code, ""));
            assert_ne!(text, GENERIC_MESSAGE, "{code:?}");
            assert!(text.contains("organisation"), "{code:?}: {text}");
            assert!(
                !text.contains('\u{2013}') && !text.contains('\u{2014}'),
                "{code:?}: {text}"
            );
        }
    }

    #[test]
    fn the_engine_message_is_shown_as_capped_plain_text() {
        let hostile = format!("\u{1b}[31m<b>no</b>\u{7}\r\n{}", "x".repeat(2_000));
        let text = session_error_text(&turn_error(TurnErrorCode::ContentPolicyBlocked, &hostile));
        assert!(text.starts_with("<b>no</b> x"), "{text}");
        assert!(!text.chars().any(char::is_control), "{text}");
        assert_eq!(text.chars().count(), MAX_MESSAGE_CHARS + 1);
    }
}
