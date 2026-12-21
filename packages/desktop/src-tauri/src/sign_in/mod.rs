mod attempt;
pub(crate) mod console_refusal;
mod engine;
mod method;
mod password;
mod refresh;
mod sso;
mod tokens;

use desktop_oidc::OidcTokens;
use ellmgate_engine_api::enrollment::SignInEndReason;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use attempt::{Attempt, Attempts};
use desktop_oidc::challenge::ChallengeStep;
use method::SsoSettings;
use password::{PasswordRefusal, PendingChange, Settled};

pub use password::PasswordSignIn;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SignInFailure {
    EngineUnavailable,
    NoConsole,
    NotConfigured,
    Unreachable,
    PortsBusy,
    BrowserUnavailable,
    Cancelled,
    SignInRejected,
    NotSignedIn,
    KeystoreUnavailable,
    EnrollmentRevoked,
    EnrolledDeviceRequired,
    DeploymentMismatch,
    UntrustedConsole,
    ConsoleMisconfigured,
    InsecureConsole,
    ConsoleMismatch,
    ConsoleInvalidResponse,
    IdentityChanged,
    SessionExpired,
    ReauthenticationRequired,
    PasswordRequired,
    TrustStoreSetAside,
    EnrolledConsoleMismatch,
    MachinePolicyInvalid,
    DeviceNotRecognised,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SignInPrompt {
    Standard,
    Fresh,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SignOutReason {
    SignedOut,
    IdpRefused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SessionEndCode {
    SessionExpired,
    ReauthenticationRequired,
    IdpRefused,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SignInState {
    pub signed_in: bool,
    pub expires_at: Option<String>,
    pub subject: Option<String>,
    pub email: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum IdentityProvider {
    Entra,
    Google,
    Okta,
    Auth0,
    Keycloak,
    Oidc,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SignInMethod {
    pub provider: Option<IdentityProvider>,
}

#[derive(Clone, Debug, Serialize, specta::Type, Event)]
pub struct SignInEnded {
    pub code: SessionEndCode,
}

#[derive(Default)]
pub(crate) struct SignInSession {
    method: tokio::sync::Mutex<Option<SsoSettings>>,
    refresher: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    pending_change: PendingChange,
    attempts: Attempts,
}

impl SignInSession {
    async fn method(&self) -> Option<SsoSettings> {
        self.method.lock().await.clone()
    }

    async fn remember(&self, method: SsoSettings) {
        *self.method.lock().await = Some(method);
    }

    fn replace_refresher(&self, next: Option<tauri::async_runtime::JoinHandle<()>>) {
        let previous = match self.refresher.lock() {
            Ok(mut slot) => std::mem::replace(&mut *slot, next),
            Err(poisoned) => std::mem::replace(&mut *poisoned.into_inner(), next),
        };
        if let Some(previous) = previous {
            previous.abort();
        }
    }

    async fn cancel_pending(&self) -> tokio::sync::MutexGuard<'_, ()> {
        let held = self.attempts.cancel().await;
        self.pending_change.put(None);
        held
    }

    fn release_refresher(&self) {
        let _ = match self.refresher.lock() {
            Ok(mut slot) => slot.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        };
    }
}

fn session(app: &AppHandle) -> tauri::State<'_, SignInSession> {
    app.state::<SignInSession>()
}

async fn current_method(app: &AppHandle) -> Result<SsoSettings, SignInFailure> {
    if let Some(method) = session(app).method().await {
        return Ok(method);
    }
    let method = method::resolve(app).await?;
    session(app).remember(method.clone()).await;
    Ok(method)
}

async fn complete(
    app: &AppHandle,
    attempt: &Attempt,
    signed: OidcTokens,
) -> Result<SignInState, SignInFailure> {
    session(app)
        .attempts
        .commit(attempt, || hand_over(app, signed))
        .await
}

async fn hand_over(app: &AppHandle, signed: OidcTokens) -> Result<SignInState, SignInFailure> {
    engine::hand_off(
        app,
        tokens::bearer_for(&signed),
        true,
        desktop_oidc::authenticated_at(&signed),
    )
    .await?;
    if let Some(replaced) = tokens::vault().take() {
        revoke_later(app, replaced);
    }
    tokens::vault().keep(&signed);
    let handle = tauri::async_runtime::spawn(refresh::run(app.clone()));
    session(app).replace_refresher(Some(handle));
    Ok(tokens::state_of(&signed))
}

fn engine_reason(reason: Option<SignOutReason>) -> Option<SignInEndReason> {
    reason.map(|reason| match reason {
        SignOutReason::SignedOut => SignInEndReason::SignedOut,
        SignOutReason::IdpRefused => SignInEndReason::IdpRefused,
    })
}

async fn revoke_held(app: &AppHandle, held: Option<OidcTokens>) {
    let (Some(held), Some(method)) = (held, session(app).method().await) else {
        return;
    };
    let _ = tokio::time::timeout(REVOKE_BUDGET, sso::revoke(&method, &held)).await;
}

fn revoke_later(app: &AppHandle, held: OidcTokens) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { revoke_held(&app, Some(held)).await });
}

const REVOKE_BUDGET: std::time::Duration = std::time::Duration::from_secs(3);

pub(crate) async fn end_session(app: &AppHandle, code: SessionEndCode) {
    session(app).release_refresher();
    let reason = (code == SessionEndCode::IdpRefused).then_some(SignInEndReason::IdpRefused);
    let _ = engine::sign_out(app, reason).await;
    if let Some(held) = tokens::vault().take() {
        revoke_later(app, held);
    }
    let _ = SignInEnded { code }.emit(app);
}

pub(crate) fn discard_saved_sign_in() {
    tokens::discard_saved();
}

pub(crate) fn end_at_exit(app: &AppHandle) {
    let Some(held) = tokens::vault().take() else {
        return;
    };
    session(app).release_refresher();
    let app = app.clone();
    tauri::async_runtime::block_on(async move {
        let ending = async {
            let _ = engine::sign_out(&app, None).await;
            revoke_held(&app, Some(held)).await;
        };
        let _ = tokio::time::timeout(EXIT_BUDGET, ending).await;
    });
}

const EXIT_BUDGET: std::time::Duration = std::time::Duration::from_secs(4);

#[tauri::command]
#[specta::specta]
pub async fn sign_in_method(app: AppHandle) -> Result<SignInMethod, SignInFailure> {
    Ok(SignInMethod {
        provider: current_method(&app).await?.provider,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn sign_in(app: AppHandle, prompt: SignInPrompt) -> Result<SignInState, SignInFailure> {
    let attempt = session(&app).attempts.begin();
    let signed = attempt
        .run(async {
            let settings = current_method(&app).await?;
            if settings.source == desktop_oidc::refusal::Source::Community {
                return Err(SignInFailure::PasswordRequired);
            }
            sso::sign_in(&app, &settings, prompt).await
        })
        .await?;
    complete(&app, &attempt, signed).await
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_sign_in(app: AppHandle) {
    drop(session(&app).cancel_pending().await);
}

async fn settle(
    app: &AppHandle,
    attempt: &Attempt,
    outcome: Settled,
) -> Result<PasswordSignIn, SignInFailure> {
    match outcome {
        Settled::Tokens(signed) => {
            session(app).pending_change.put(None);
            let state = complete(app, attempt, signed).await?;
            Ok(PasswordSignIn::SignedIn { state })
        }
        Settled::Reply {
            keep_session,
            reply,
        } => {
            session(app)
                .attempts
                .commit(attempt, move || async move {
                    session(app).pending_change.put(keep_session);
                    Ok(reply)
                })
                .await
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn password_sign_in(
    app: AppHandle,
    email: String,
    password: String,
) -> Result<PasswordSignIn, SignInFailure> {
    let attempt = session(&app).attempts.begin();
    session(&app).pending_change.put(None);
    let outcome = attempt
        .run(async {
            let settings = current_method(&app).await?;
            password::require_community(&settings)?;
            if !password::credentials_acceptable(&email, &password) {
                return Ok(None);
            }
            let step = ChallengeStep::Password {
                username: email.trim(),
                password: &password,
            };
            password::challenge(&settings, &step).await.map(Some)
        })
        .await?;
    match outcome {
        Some(outcome) => settle(&app, &attempt, password::settle(outcome)).await,
        None => Ok(password::local_reply(PasswordRefusal::InvalidCredentials)),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn change_initial_password(
    app: AppHandle,
    new_password: String,
) -> Result<PasswordSignIn, SignInFailure> {
    let settings = current_method(&app).await?;
    password::require_community(&settings)?;
    let attempt = session(&app).attempts.begin();
    let Some(auth_session) = session(&app).pending_change.take() else {
        return Ok(password::local_reply(PasswordRefusal::SessionExpired));
    };
    if !password::new_password_acceptable(&new_password) {
        let kept = Settled::Reply {
            keep_session: Some(auth_session),
            reply: password::local_reply(PasswordRefusal::InvalidNewPassword),
        };
        return settle(&app, &attempt, kept).await;
    }
    let step = ChallengeStep::PasswordChange {
        auth_session: &auth_session,
        new_password: &new_password,
    };
    let outcome = attempt.run(password::challenge(&settings, &step)).await?;
    settle(&app, &attempt, password::settle(outcome)).await
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out(app: AppHandle, reason: Option<SignOutReason>) -> Result<(), SignInFailure> {
    let session = session(&app);
    let _settled = session.cancel_pending().await;
    session.replace_refresher(None);
    let held = tokens::vault().take();
    let outcome = engine::sign_out(&app, engine_reason(reason)).await;
    revoke_held(&app, held).await;
    outcome
}

#[tauri::command]
#[specta::specta]
pub fn sign_in_state() -> SignInState {
    tokens::vault()
        .current()
        .map(|held| tokens::state_of(&held))
        .unwrap_or_default()
}

#[tauri::command]
#[specta::specta]
pub async fn resume_sign_in(app: AppHandle) -> Result<SignInState, SignInFailure> {
    let held = tokens::vault()
        .current()
        .ok_or(SignInFailure::NotSignedIn)?;
    engine::hand_off(
        &app,
        tokens::bearer_for(&held),
        false,
        desktop_oidc::authenticated_at(&held),
    )
    .await?;
    Ok(tokens::state_of(&held))
}

#[tauri::command]
#[specta::specta]
pub async fn refresh_sign_in(app: AppHandle) -> Result<SignInState, SignInFailure> {
    match refresh::refresh_now(&app).await {
        Ok(renewed) => Ok(tokens::state_of(&renewed)),
        Err(refresh::Failure::End(code)) => {
            end_session(&app, code).await;
            Err(SignInFailure::SessionExpired)
        }
        Err(refresh::Failure::Retry) => Err(SignInFailure::Unreachable),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_and_outcomes_cross_the_ipc_boundary_as_typed_codes() {
        assert_eq!(
            serde_json::to_value(SignInFailure::EnrollmentRevoked).unwrap_or_default(),
            serde_json::json!("enrollment_revoked")
        );
        assert_eq!(
            serde_json::to_value(SignInMethod {
                provider: Some(IdentityProvider::Auth0)
            })
            .unwrap_or_default(),
            serde_json::json!({ "provider": "auth0" })
        );
        assert_eq!(
            serde_json::to_value(SignInEnded {
                code: SessionEndCode::IdpRefused
            })
            .unwrap_or_default(),
            serde_json::json!({ "code": "idp_refused" })
        );
    }

    #[test]
    fn a_signed_out_state_carries_nothing() {
        assert_eq!(
            serde_json::to_value(SignInState::default()).unwrap_or_default(),
            serde_json::json!({
                "signedIn": false,
                "expiresAt": null,
                "subject": null,
                "email": null,
                "displayName": null
            })
        );
    }

    #[test]
    fn cancelling_drops_a_pending_password_change_and_the_attempt() {
        let session = SignInSession::default();
        let attempt = session.attempts.begin();
        session
            .pending_change
            .put(Some(String::from("pending-change-handle")));
        let cancelled = tokio::runtime::Builder::new_current_thread()
            .build()
            .map(|runtime| runtime.block_on(async { drop(session.cancel_pending().await) }));
        assert!(cancelled.is_ok());
        assert!(!session.pending_change.holds());
        assert!(!attempt.is_current());
    }

    #[test]
    fn only_an_idp_refusal_is_reported_to_the_engine_as_one() {
        assert_eq!(engine_reason(None), None);
        assert_eq!(
            engine_reason(Some(SignOutReason::IdpRefused)),
            Some(SignInEndReason::IdpRefused)
        );
    }
}
