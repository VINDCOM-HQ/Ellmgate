use std::sync::{Mutex, PoisonError};

use desktop_oidc::bearer_for;
use desktop_oidc::refresh::RefreshNext;
use ellmgate_client::Client;
use ellmgate_tui_core::enterprise::{SignInPrompt, SignInPromptCallback};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

use crate::session_end;
use crate::sign_in_audit::{self, SignInKind};
use crate::startup_guidance;
use crate::state::{AppEvent, AppState};

pub(crate) fn forget_session(app: &AppState) {
    let held = ellmgate_tui_core::tokens::process().take();
    if let (Some(tokens), Some(config)) = (held, app.auth_config.clone()) {
        tokio::spawn(async move {
            let _ = ellmgate_tui_core::oidc_sign_in::revoke(&config, &tokens).await;
        });
    }
}

pub(crate) async fn end_session_at_exit(app: &AppState, client: &Client, owns_engine: bool) {
    let held = ellmgate_tui_core::tokens::process().take();
    if owns_engine && app.auth_state.is_authenticated() {
        let _ = tokio::time::timeout(
            EXIT_SIGN_OUT_BUDGET,
            client.end_session(ellmgate_client::SessionEnd::SignedOut),
        )
        .await;
    }
    if let (Some(tokens), Some(config)) = (held, app.auth_config.as_ref()) {
        let _ = tokio::time::timeout(
            EXIT_SIGN_OUT_BUDGET,
            ellmgate_tui_core::oidc_sign_in::revoke(config, &tokens),
        )
        .await;
    }
}

const EXIT_SIGN_OUT_BUDGET: std::time::Duration = std::time::Duration::from_secs(3);

fn discard_saved_sign_in(deployment: &str) {
    let Ok(dir) = ellmgate_tui_core::managed_dir::user_state_dir() else {
        return;
    };
    if ellmgate_tui_core::tokens::discard_saved(&dir, deployment).is_err() {
        tracing::warn!(
            event = "sign_in",
            outcome = "saved_sign_in_not_discarded",
            "a sign-in saved by an earlier version could not be removed"
        );
    }
}

pub(crate) fn resolve_auth(client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let tx = tx.clone();
    let client = client.clone();
    tokio::spawn(async move {
        let event = match client.sign_in_settings().await {
            Ok(settings) => match ellmgate_tui_core::config::from_settings(settings) {
                Some(config) => {
                    discard_saved_sign_in(&config.admin_console_url);
                    AppEvent::AuthConfigResolved(Some(Box::new(config)))
                }
                None => AppEvent::ConfigUnavailable(startup_guidance::message(
                    &startup_guidance::Cause::Unusable,
                    startup_guidance::BuildKind::current(),
                )),
            },
            Err(error) => {
                let code = error
                    .downcast_ref::<ellmgate_client::EngineError>()
                    .map(|refusal| refusal.code.clone());
                AppEvent::ConfigUnavailable(resolve_failure_message(&client, code.as_deref()).await)
            }
        };
        let _ = tx.send(event).await;
    });
}

pub(crate) async fn resolve_failure_message(client: &Client, code: Option<&str>) -> String {
    let enrolment = if startup_guidance::needs_enrolment_status(code) {
        client.enrollment_status().await.ok()
    } else {
        None
    };
    startup_guidance::message(
        &startup_guidance::cause(code, enrolment.as_ref()),
        startup_guidance::BuildKind::current(),
    )
}

pub(crate) fn start_enterprise_login(app: &AppState, client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let Some(config) = app.auth_config.clone() else {
        return;
    };
    let provider = ellmgate_tui_core::oidc_sign_in::provider_for(&config, &app.enterprise_auth);
    let freshness = if app.fresh_sign_in_required {
        ellmgate_tui_core::enterprise::LoginFreshness::Fresh
    } else {
        ellmgate_tui_core::enterprise::LoginFreshness::Standard
    };
    let kind = SignInKind::of(app);
    let tx = tx.clone();
    let runtime_client = client.clone();
    let prompt_tx = tx.clone();
    let on_prompt: SignInPromptCallback = std::sync::Arc::new(move |prompt| {
        let _ = prompt_tx.try_send(prompt_event(prompt));
    });
    let task = tokio::spawn(async move {
        match provider.login(&config, freshness, on_prompt).await {
            Ok(tokens) => {
                if let Err(error) = runtime_client
                    .set_session_bearer(
                        bearer_for(&tokens),
                        true,
                        desktop_oidc::authenticated_at(&tokens),
                    )
                    .await
                {
                    sign_in_audit::note(sign_in_audit::bearer_refused(&error));
                    let _ = tx.send(runtime_bearer_failure(error)).await;
                    return;
                }
                keep(&config.admin_console_url, &tokens);
                sign_in_audit::note(sign_in_audit::signed_in(kind));
                let _ = tx.send(AppEvent::AuthSucceeded(Box::new(tokens))).await;
            }
            Err(message) => {
                sign_in_audit::note(sign_in_audit::sign_in_failed(
                    ellmgate_tui_core::sign_in_failure::enterprise_failure_code(&message),
                ));
                let _ = tx.send(AppEvent::AuthFailed(message)).await;
            }
        }
    });
    track_enterprise_login(task.abort_handle());
}

static ENTERPRISE_LOGIN: Mutex<Option<AbortHandle>> = Mutex::new(None);

fn prompt_event(prompt: SignInPrompt) -> AppEvent {
    match prompt {
        SignInPrompt::Browser { url } => AppEvent::AuthUrl(url),
        SignInPrompt::DeviceCode(code) => AppEvent::DeviceCodePrompt(code),
    }
}

pub(crate) fn track_enterprise_login(handle: AbortHandle) {
    let previous = ENTERPRISE_LOGIN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(handle);
    if let Some(previous) = previous {
        previous.abort();
    }
}

pub(crate) fn cancel_enterprise_login() -> bool {
    let running = ENTERPRISE_LOGIN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    let Some(running) = running else {
        return false;
    };
    let in_flight = !running.is_finished();
    running.abort();
    in_flight
}

pub(crate) fn refresh_tokens(app: &AppState, client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let Some(config) = app.auth_config.clone() else {
        return;
    };
    let provider = ellmgate_tui_core::oidc_sign_in::provider_for(&config, &app.enterprise_auth);
    let tx = tx.clone();
    let runtime_client = client.clone();
    tokio::spawn(async move {
        let session = ellmgate_tui_core::tokens::process();
        let Some(existing) = session.current(&config.admin_console_url) else {
            return;
        };
        if !existing.needs_refresh(now_ms()) {
            return;
        }
        match provider.refresh(&config, &existing).await {
            Ok(tokens) => {
                if !session.replace(&config.admin_console_url, &existing, &tokens) {
                    let _ = ellmgate_tui_core::oidc_sign_in::revoke(&config, &tokens).await;
                    return;
                }
                if let Err(error) = runtime_client
                    .set_session_bearer(
                        bearer_for(&tokens),
                        false,
                        desktop_oidc::authenticated_at(&tokens),
                    )
                    .await
                {
                    if let Some(entry) = sign_in_audit::refreshed_bearer_refused(&error) {
                        sign_in_audit::note(entry);
                    }
                    let _ = tx.send(runtime_bearer_failure(error)).await;
                }
            }
            Err(error) => {
                let next = session_end::next_after_refresh_failure(&config, &error);
                let Some(ended) = sign_in_audit::refresh_failed(next) else {
                    return;
                };
                sign_in_audit::note(ended);
                session.take();
                if next == RefreshNext::AccountRefused {
                    session_end::end_after_refusal(&runtime_client).await;
                }
                let _ = tx.send(AppEvent::ReauthRequired).await;
            }
        }
    });
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn runtime_bearer_failure(error: ellmgate_client::SessionBearerError) -> AppEvent {
    if matches!(
        error,
        ellmgate_client::SessionBearerError::ReauthenticationRequired
    ) {
        AppEvent::RuntimeReauthenticationRequired
    } else if error.requires_sign_in() {
        AppEvent::RuntimeSessionExpired(ellmgate_client::ExpiryReason::Unknown)
    } else {
        AppEvent::ConfigUnavailable(error.message())
    }
}

pub(crate) fn keep(deployment: &str, tokens: &ellmgate_tui_core::tokens::UserTokens) {
    ellmgate_tui_core::tokens::process().keep(deployment, tokens);
}

#[cfg(test)]
mod sign_in_task_tests {
    use super::*;
    use ellmgate_tui_core::enterprise::DeviceCodePrompt;

    #[test]
    fn each_prompt_becomes_its_own_event() {
        assert!(matches!(
            prompt_event(SignInPrompt::Browser { url: "https://idp.example/a".to_string() }),
            AppEvent::AuthUrl(url) if url == "https://idp.example/a"
        ));
        let code = DeviceCodePrompt {
            verification_uri: "https://idp.example/device".to_string(),
            verification_uri_complete: None,
            user_code: "WDJB-MJHT".to_string(),
            idp_host: "idp.example".to_string(),
            expires_at_ms: 1,
            reason: String::new(),
        };
        assert!(matches!(
            prompt_event(SignInPrompt::DeviceCode(code.clone())),
            AppEvent::DeviceCodePrompt(shown) if shown == code
        ));
    }

    #[tokio::test]
    async fn cancelling_and_restarting_abort_the_running_sign_in() {
        let first = tokio::spawn(std::future::pending::<()>());
        track_enterprise_login(first.abort_handle());
        let second = tokio::spawn(std::future::pending::<()>());
        track_enterprise_login(second.abort_handle());
        assert!(first.await.is_err_and(|error| error.is_cancelled()));
        assert!(cancel_enterprise_login());
        assert!(second.await.is_err_and(|error| error.is_cancelled()));
        assert!(!cancel_enterprise_login());
        let ended = tokio::spawn(async {});
        let handle = ended.abort_handle();
        assert!(ended.await.is_ok());
        track_enterprise_login(handle);
        assert!(!cancel_enterprise_login());
    }
}
