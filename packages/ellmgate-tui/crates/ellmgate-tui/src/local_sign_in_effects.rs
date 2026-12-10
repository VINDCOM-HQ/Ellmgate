use desktop_oidc::bearer_for;
use desktop_oidc::refresh::RefreshNext;
use ellmgate_client::Client;
use ellmgate_tui_core::config::AuthConfig;
use ellmgate_tui_core::local_sign_in::{self, LocalOutcome, LocalStep};
use ellmgate_tui_core::tokens::UserTokens;
use tokio::sync::mpsc;

use crate::auth_effects::{persist, runtime_bearer_failure, track_enterprise_login};
use crate::session_end;
use crate::sign_in_audit::{self, SignInKind};
use crate::state::{AppEvent, AppState};

pub(crate) const SAVED_SIGN_IN_ENDED: &str = "Your saved sign-in has ended. Sign in again.";

pub(crate) async fn signed_in(
    config: &AuthConfig,
    client: &Client,
    tokens: UserTokens,
    kind: SignInKind,
) -> AppEvent {
    if let Err(message) = persist(&config.admin_console_url, &tokens) {
        sign_in_audit::note(sign_in_audit::sign_in_failed(
            sign_in_audit::KEYSTORE_UNAVAILABLE,
        ));
        return AppEvent::AuthFailed(message);
    }
    match client
        .set_session_bearer(
            bearer_for(&tokens),
            true,
            desktop_oidc::authenticated_at(&tokens),
        )
        .await
    {
        Ok(()) => {
            sign_in_audit::note(sign_in_audit::signed_in(kind));
            AppEvent::AuthSucceeded(Box::new(tokens))
        }
        Err(error) => {
            sign_in_audit::note(sign_in_audit::bearer_refused(&error));
            runtime_bearer_failure(error)
        }
    }
}

pub(crate) fn note_local_failure(outcome: &LocalOutcome) {
    if let Some(code) = ellmgate_tui_core::sign_in_failure::local_failure_code(outcome) {
        sign_in_audit::note(sign_in_audit::sign_in_failed(code));
    }
}

pub(crate) fn event_for_outcome(outcome: LocalOutcome) -> Result<UserTokens, Box<AppEvent>> {
    match outcome {
        LocalOutcome::SignedIn(tokens) => Ok(*tokens),
        other => Err(Box::new(AppEvent::LocalSignInReply(other))),
    }
}

pub(crate) fn submit(
    app: &AppState,
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    step: LocalStep,
) {
    let Some(config) = app.auth_config.clone() else {
        return;
    };
    let kind = SignInKind::of(app);
    let tx = tx.clone();
    let client = client.clone();
    let task = tokio::spawn(async move {
        let outcome = local_sign_in::sign_in(&config, &step).await;
        drop(step);
        note_local_failure(&outcome);
        let event = match event_for_outcome(outcome) {
            Ok(tokens) => signed_in(&config, &client, tokens, kind).await,
            Err(event) => *event,
        };
        let _ = tx.send(event).await;
    });
    track_enterprise_login(task.abort_handle());
}

async fn resumed(config: &AuthConfig, client: &Client) -> AppEvent {
    let Ok(dir) = ellmgate_tui_core::managed_dir::user_state_dir() else {
        return AppEvent::LocalSignInRequired(None);
    };
    let existing = match ellmgate_tui_core::tokens::read(&dir, &config.admin_console_url) {
        Ok(Some(tokens)) if tokens.refresh_token.is_some() => tokens,
        _ => return AppEvent::LocalSignInRequired(None),
    };
    let provider = ellmgate_tui_core::oidc_sign_in::OidcSignIn;
    match ellmgate_tui_core::enterprise::EnterpriseAuth::refresh(&provider, config, &existing).await
    {
        Ok(tokens) => signed_in(config, client, tokens, SignInKind::Resumed).await,
        Err(error) => {
            let next = session_end::next_after_refresh_failure(config, &error);
            let Some(ended) = sign_in_audit::refresh_failed(next) else {
                return AppEvent::LocalSignInRequired(None);
            };
            sign_in_audit::note(ended);
            let _ = ellmgate_tui_core::tokens::clear(&dir, &config.admin_console_url);
            if next == RefreshNext::AccountRefused {
                session_end::end_after_refusal(client).await;
            }
            AppEvent::LocalSignInRequired(Some(String::from(SAVED_SIGN_IN_ENDED)))
        }
    }
}

pub(crate) fn resume(app: &AppState, client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let Some(config) = app.auth_config.clone() else {
        return;
    };
    if !local_sign_in::uses_local_sign_in(&config) {
        return;
    }
    let tx = tx.clone();
    let client = client.clone();
    let task = tokio::spawn(async move {
        let event = resumed(&config, &client).await;
        let _ = tx.send(event).await;
    });
    track_enterprise_login(task.abort_handle());
}

#[cfg(test)]
#[path = "local_sign_in_effects_tests.rs"]
mod tests;
