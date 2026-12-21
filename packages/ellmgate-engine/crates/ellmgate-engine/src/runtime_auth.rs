use std::sync::{OnceLock, RwLock};

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use crate::AppState;

mod bound_credential;
#[cfg(any(test, feature = "testing"))]
mod credential_test_guard;
mod device;
mod identity;
mod sign_out;

pub use bound_credential::install_bound_credential;
#[cfg(any(test, feature = "testing"))]
pub use credential_test_guard::CredentialTestGuard;
pub(crate) use sign_out::sign_out;
#[cfg(test)]
use sign_out::{SignOutQuery, deregistration_url};

use device::{
    IdentityRequest, enrolled_device_required_response, machine_revoked_after_registration,
    verify_identity,
};
pub(crate) use identity::clear_identity_cache;
use identity::{
    IdentityFailure, cache_verified_identity, deployment_mismatch_response, identity_cache,
    invalidate_identity_cache, offline_binding,
};

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const MAX_OFFLINE_AGE_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone)]
struct ActiveCredential {
    bearer: String,
    expires_at_ms: u64,
}

pub(crate) fn generation() -> u64 {
    GENERATION.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn drop_credential() {
    tracing::debug!(
        event = "local_access",
        outcome = "credential_dropped",
        "the runtime sign-in credential was dropped and open event streams will close"
    );
    GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    crate::abort::trigger_all();
    crate::heartbeat::forget_status();
    crate::enrollment::device_cert::forget();
    if let Ok(mut value) = credential().write() {
        *value = None;
    }
}

fn revoke(state: &AppState) {
    let _ = state.storage.lock_identity();
    drop_credential();
    invalidate_identity_cache();
}

#[cfg(any(test, feature = "testing"))]
pub fn credential_test_lock() -> std::sync::MutexGuard<'static, ()> {
    static CREDENTIAL_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    CREDENTIAL_TEST_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn end_session(state: &AppState) {
    revoke(state);
}

#[derive(Clone, Copy)]
pub(crate) struct TrustedLocalTransport(pub bool);

fn credential() -> &'static RwLock<Option<ActiveCredential>> {
    static CREDENTIAL: OnceLock<RwLock<Option<ActiveCredential>>> = OnceLock::new();
    CREDENTIAL.get_or_init(|| RwLock::new(None))
}

pub fn bearer() -> Option<String> {
    credential().read().ok().and_then(|value| {
        value
            .as_ref()
            .filter(|active| active.expires_at_ms > crate::clock::now_ms())
            .map(|active| active.bearer.clone())
    })
}

const MAX_PRINCIPAL_PART: usize = 512;

fn local_principal() -> crate::id_mint::GatewayPrincipal {
    let subject = crate::config::os_account_name()
        .filter(|value| value.len() <= MAX_PRINCIPAL_PART)
        .unwrap_or_else(|| String::from("local-user"));
    crate::id_mint::GatewayPrincipal {
        tenant: String::from("local"),
        subject,
    }
}

pub(crate) fn gateway_principal(
    storage: &crate::storage::Storage,
) -> Result<crate::id_mint::GatewayPrincipal, crate::turn_gate::Refusal> {
    if let Some(binding) = storage.bound_identity() {
        return Ok(crate::id_mint::GatewayPrincipal {
            tenant: binding.tenant_id,
            subject: binding.subject,
        });
    }
    if storage.requires_identity() {
        return Err(crate::turn_gate::Refusal::SignInRequired);
    }
    Ok(local_principal())
}

pub(crate) fn access_active(storage: &crate::storage::Storage) -> bool {
    !storage.requires_identity()
        || credential()
            .read()
            .ok()
            .and_then(|value| {
                value
                    .as_ref()
                    .map(|active| active.expires_at_ms > crate::clock::now_ms())
            })
            .unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SessionCredential {
    bearer: String,
    #[serde(default, rename = "agentType")]
    agent_type: Option<String>,
    #[serde(default, rename = "agentVersion")]
    agent_version: Option<String>,
    #[serde(default)]
    interactive: bool,
    #[serde(default, rename = "authenticatedAt")]
    authenticated_at: Option<ellmgate_engine_api::Timestamp>,
}

static SESSION_CHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn local_session_refusal(transport: TrustedLocalTransport) -> Option<Response> {
    (!transport.0 || crate::bot_mode::current().is_bot()).then(|| {
        crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::LocalTransportRequired)
            .into_response()
    })
}

pub fn valid_bearer(value: &str) -> bool {
    !value.is_empty() && value.len() <= 32768 && value.bytes().all(|byte| byte.is_ascii_graphic())
}

pub async fn guard_storage(
    State(state): State<AppState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let path = request.uri().path();
    if let Some(expired) =
        crate::session_timeout::guard(&state, request.method(), path, crate::clock::now_ms())
    {
        return expired;
    }
    let protected = crate::route_catalog::storage_guarded(request.method(), path);
    let active = access_active(&state.storage);
    let refusal = protected
        .then(|| refusal_reason(active, active && state.storage.ensure_access().is_ok()))
        .flatten();
    if let Some(reason) = refusal {
        tracing::debug!(
            event = "local_access",
            outcome = "refused",
            reason,
            path,
            "a protected local route was refused"
        );
        if !active {
            revoke(&state);
        }
        return crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::StorageLocked)
            .with_detail("reason", serde_json::json!(reason))
            .into_response();
    }
    let mut response = next.run(request).await;
    if protected && state.storage.ensure_access().is_err() {
        return crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::StorageUnavailable)
            .into_response();
    }
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}

fn refusal_reason(active: bool, storage_available: bool) -> Option<&'static str> {
    if !active {
        Some("no_active_sign_in")
    } else if !storage_available {
        Some("storage_unavailable")
    } else {
        None
    }
}

pub(crate) async fn update(
    State(state): State<AppState>,
    axum::Extension(transport): axum::Extension<TrustedLocalTransport>,
    Json(input): Json<SessionCredential>,
) -> Response {
    if let Some(refused) = local_session_refusal(transport) {
        return refused;
    }
    let _update = SESSION_CHANGE.lock().await;
    if !valid_bearer(&input.bearer) {
        return crate::api_errors::ApiError::invalid_request(
            "bearer",
            "Invalid session credential",
        )
        .into_response();
    }
    let Ok(host_client) = crate::heartbeat::validate_host_client(
        input.agent_type.as_deref(),
        input.agent_version.as_deref(),
    ) else {
        return crate::api_errors::ApiError::invalid_request(
            "agentType",
            "Invalid client identity",
        )
        .into_response();
    };
    let presented = input.bearer;
    let initial_authentication = credential()
        .read()
        .map(|value| value.is_none())
        .unwrap_or(false);
    let hand_off = crate::session_timeout::HandOff {
        authenticated_at_ms: input
            .authenticated_at
            .map(ellmgate_engine_api::Timestamp::as_millis),
        fresh_token: credential()
            .read()
            .map(|value| {
                value
                    .as_ref()
                    .is_none_or(|active| active.bearer != presented)
            })
            .unwrap_or(false),
    };
    let now_ms = crate::clock::now_ms();
    let configured = match crate::enrollment::console::resolve_admin_console() {
        Ok(configured) => configured,
        Err(error) => {
            tracing::warn!(reason = %error, "the configured admin console URL is not valid");
            revoke(&state);
            return crate::api_errors::ApiError::new(
                crate::api_errors::ErrorCode::ConsoleMisconfigured,
            )
            .into_response();
        }
    };
    if let Some(console) = configured {
        if let Some(refused) = crate::enrollment::managed::sign_in_refusal(&console).await {
            revoke(&state);
            return refused;
        }
        let resolution = match crate::deployment_binding::resolve_runtime_trust(&console).await {
            Ok(resolution) => resolution,
            Err(error) => {
                tracing::warn!(reason = %error, "runtime trust resolution failed");
                revoke(&state);
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::SignInUnverified,
                )
                .into_response();
            }
        };
        let trust_generation = crate::config_trust::generation();
        let fresh = crate::session_timeout::fresh_hand_off(input.interactive, &hand_off);
        let verification = verify_identity(
            &state,
            &IdentityRequest {
                console: &console,
                token: &presented,
                resolution: &resolution,
                fresh,
            },
        )
        .await;
        if let Err(error) = &verification {
            tracing::warn!(reason = %error, "runtime identity verification failed");
        }
        let cache = identity_cache().ok();
        let online_binding = verification.as_ref().ok().cloned();
        let bound_deployment = crate::config_trust::generation()
            .eq(&trust_generation)
            .then(|| resolution.bound_deployment())
            .flatten();
        let binding = match offline_binding(
            verification,
            cache.as_ref(),
            &presented,
            &console,
            bound_deployment,
            now_ms,
        ) {
            Ok(binding) => binding,
            Err(IdentityFailure::Unauthorized) => {
                revoke(&state);
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::Unauthorized,
                )
                .into_response();
            }
            Err(IdentityFailure::UntrustedConsole) => {
                revoke(&state);
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::SignInUnverified,
                )
                .into_response();
            }
            Err(IdentityFailure::DeploymentMismatch { console_host }) => {
                revoke(&state);
                return deployment_mismatch_response(&console_host);
            }
            Err(IdentityFailure::Unavailable) => {
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::ConsoleUnavailable,
                )
                .into_response();
            }
            Err(IdentityFailure::Revoked) => {
                revoke(&state);
                return crate::enrollment::managed::revoked_response(&console);
            }
            Err(IdentityFailure::EnrolledDeviceRequired) => {
                revoke(&state);
                return enrolled_device_required_response();
            }
            Err(IdentityFailure::DeviceNotRecognised) => {
                revoke(&state);
                return identity::device_not_recognised_response(Some(console.host()));
            }
        };
        if online_binding.is_some()
            && crate::config_trust::generation() == trust_generation
            && let Some(cache) = cache
            && cache_verified_identity(&cache, &presented, &binding, now_ms).is_err()
        {
            tracing::warn!("verified identity cache update failed");
        }
        match state.storage.identity_conflicts(&binding) {
            Ok(true) => {
                revoke(&state);
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::IdentityChanged,
                )
                .into_response();
            }
            Err(_) => {
                return crate::api_errors::ApiError::new(
                    crate::api_errors::ErrorCode::StorageUnavailable,
                )
                .into_response();
            }
            Ok(false) => {}
        }
        let session_binding = binding.clone();
        if state.storage.bind_identity(binding).is_err() {
            return crate::api_errors::ApiError::new(
                crate::api_errors::ErrorCode::StorageUnavailable,
            )
            .into_response();
        }
        if let Some(refused) = crate::session_timeout::admission(
            &state,
            &console,
            &session_binding,
            &hand_off,
            input.interactive,
            initial_authentication,
        )
        .await
        {
            return refused;
        }
        if initial_authentication && crate::retention::apply_before_access(&state).is_err() {
            revoke(&state);
            return crate::api_errors::ApiError::new(
                crate::api_errors::ErrorCode::StorageUnavailable,
            )
            .into_response();
        }
        if initial_authentication
            && crate::session::clear_stale_compacting_markers(&state.storage).is_err()
        {
            revoke(&state);
            return crate::api_errors::ApiError::new(
                crate::api_errors::ErrorCode::StorageUnavailable,
            )
            .into_response();
        }
        if machine_revoked_after_registration(&state, &console, &presented, &session_binding).await
        {
            revoke(&state);
            return crate::enrollment::managed::revoked_response(&console);
        }
    }
    if let Some(client) = host_client {
        crate::heartbeat::set_host_client(client);
    }
    match credential().write() {
        Ok(mut value) => {
            let token_expiry = crate::provision::decode_expiry(&presented)
                .map(|seconds| seconds.saturating_mul(1000))
                .unwrap_or_else(|| now_ms.saturating_add(MAX_OFFLINE_AGE_MS));
            *value = Some(ActiveCredential {
                bearer: presented,
                expires_at_ms: token_expiry.min(now_ms.saturating_add(MAX_OFFLINE_AGE_MS)),
            });
            drop(value);
            if initial_authentication {
                crate::heartbeat::wake();
            }
            crate::session_timeout::sign_in_status_response(&state)
        }
        Err(_) => {
            crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::StorageUnavailable)
                .into_response()
        }
    }
}

#[cfg(test)]
#[path = "runtime_auth_tests.rs"]
mod tests;
