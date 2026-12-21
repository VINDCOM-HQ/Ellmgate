use std::time::Duration;

use desktop_oidc::refresh::{RefreshNext, next_after};
use desktop_oidc::refusal::Source;
use desktop_oidc::{OidcTokens, TokenError};
use tauri::{AppHandle, Manager};

use super::{SessionEndCode, SignInFailure, SignInSession, engine, sso, tokens};

const MAX_FAILURES: u32 = 3;
const MIN_WAIT: Duration = Duration::from_secs(30);
const RETRY_WAIT: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Retry,
    End(SessionEndCode),
}

pub(crate) fn failure_of(error: Option<&TokenError>, source: Source) -> Failure {
    match error.map(|error| next_after(error, source)) {
        Some(RefreshNext::RetryLater) => Failure::Retry,
        Some(RefreshNext::AccountRefused) => Failure::End(SessionEndCode::IdpRefused),
        Some(RefreshNext::SignInAgain) | None => Failure::End(SessionEndCode::SessionExpired),
    }
}

pub(crate) fn after_failures(failure: Failure, failures: u32) -> Failure {
    match failure {
        Failure::Retry if failures >= MAX_FAILURES => Failure::End(SessionEndCode::SessionExpired),
        other => other,
    }
}

pub(crate) async fn refresh_now(app: &AppHandle) -> Result<OidcTokens, Failure> {
    let session = app.state::<SignInSession>();
    let settings = session
        .method()
        .await
        .ok_or(Failure::End(SessionEndCode::SessionExpired))?;
    let current = tokens::vault()
        .current()
        .ok_or(Failure::End(SessionEndCode::SessionExpired))?;
    let renewed = sso::refresh(&settings, &current)
        .await
        .map_err(|error| failure_of(error.as_ref(), settings.source))?;
    if !tokens::vault().replace(&current, &renewed) {
        let _ = sso::revoke(&settings, &renewed).await;
        return Err(Failure::Retry);
    }
    match engine::hand_off(
        app,
        tokens::bearer_for(&renewed),
        false,
        desktop_oidc::authenticated_at(&renewed),
    )
    .await
    {
        Ok(()) => Ok(renewed),
        Err(SignInFailure::ReauthenticationRequired) => {
            Err(Failure::End(SessionEndCode::ReauthenticationRequired))
        }
        Err(SignInFailure::SessionExpired) => Err(Failure::End(SessionEndCode::SessionExpired)),
        Err(_) => Err(Failure::Retry),
    }
}

fn wait_until(due_secs: u64) -> Duration {
    Duration::from_secs(due_secs.saturating_sub(desktop_oidc::current_epoch_secs())).max(MIN_WAIT)
}

pub(crate) async fn run(app: AppHandle) {
    let mut failures = 0u32;
    loop {
        let due = tokens::vault()
            .current()
            .map_or(0, |current| tokens::refresh_due_at(&current));
        let wait = if failures == 0 {
            wait_until(due)
        } else {
            RETRY_WAIT
        };
        tokio::time::sleep(wait).await;
        match refresh_now(&app).await {
            Ok(_) => failures = 0,
            Err(failure) => {
                failures = failures.saturating_add(1);
                if let Failure::End(code) = after_failures(failure, failures) {
                    super::end_session(&app, code).await;
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_oidc::refusal::Rejection;

    fn rejected(body: &str) -> TokenError {
        TokenError::Rejected(Rejection::from_reply(400, body))
    }

    #[test]
    fn a_refused_account_ends_the_session_as_an_idp_refusal_only_from_its_own_issuer() {
        let entra =
            rejected(r#"{"error":"invalid_grant","error_description":"AADSTS50057: disabled"}"#);
        let console = rejected(r#"{"error":"access_denied","reason":"account_refused"}"#);
        assert_eq!(
            failure_of(Some(&entra), Source::Enterprise),
            Failure::End(SessionEndCode::IdpRefused)
        );
        assert_eq!(
            failure_of(Some(&console), Source::Community),
            Failure::End(SessionEndCode::IdpRefused)
        );
        assert_eq!(
            failure_of(Some(&console), Source::Enterprise),
            Failure::End(SessionEndCode::SessionExpired)
        );
    }

    #[test]
    fn only_a_refresh_that_never_left_the_device_is_retried() {
        assert_eq!(
            failure_of(Some(&TokenError::NotSent), Source::Community),
            Failure::Retry
        );
    }

    #[test]
    fn a_refresh_that_may_have_reached_the_idp_ends_the_session() {
        for error in [
            TokenError::Indeterminate,
            TokenError::InvalidResponse,
            rejected(r#"{"error":"invalid_grant"}"#),
            TokenError::Rejected(Rejection::from_reply(503, "")),
        ] {
            assert_eq!(
                failure_of(Some(&error), Source::Enterprise),
                Failure::End(SessionEndCode::SessionExpired)
            );
        }
    }

    #[test]
    fn a_missing_refresh_token_ends_the_session() {
        assert_eq!(
            failure_of(None, Source::Community),
            Failure::End(SessionEndCode::SessionExpired)
        );
    }

    #[test]
    fn repeated_retries_give_up_after_three_attempts() {
        assert_eq!(after_failures(Failure::Retry, 2), Failure::Retry);
        assert_eq!(
            after_failures(Failure::Retry, 3),
            Failure::End(SessionEndCode::SessionExpired)
        );
        assert_eq!(
            after_failures(Failure::End(SessionEndCode::IdpRefused), 1),
            Failure::End(SessionEndCode::IdpRefused)
        );
    }

    #[test]
    fn the_refresh_never_spins_faster_than_the_floor() {
        assert_eq!(wait_until(0), MIN_WAIT);
        assert!(wait_until(desktop_oidc::current_epoch_secs() + 600) > MIN_WAIT);
    }
}
