use std::sync::OnceLock;

use axum::response::{IntoResponse, Response};
use ellmgate_local_storage::{Binding, SecureStore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::MAX_OFFLINE_AGE_MS;
use crate::deployment_binding::RuntimeIdentityError;
use crate::enrollment::console::AdminConsole;

const CACHE_KEY: &[&str] = &["verified", "identity"];
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CachedIdentity {
    bearer_fingerprint: String,
    binding: crate::storage::StorageBinding,
    token_expires_at_ms: u64,
    verified_at_ms: u64,
}

#[cfg(not(any(test, feature = "testing")))]
fn identity_cache_root() -> std::path::PathBuf {
    crate::storage::data_dir().join("identity-cache")
}

#[cfg(any(test, feature = "testing"))]
fn identity_cache_root() -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "ellmgate-runtime-auth-cache-{}",
        std::process::id()
    ))
}

pub(super) fn identity_cache() -> anyhow::Result<SecureStore> {
    static CACHE: OnceLock<SecureStore> = OnceLock::new();
    if let Some(cache) = CACHE.get() {
        return Ok(cache.clone());
    }
    let binding = Binding::local(String::from("verified-identity-cache-v1"))?;
    #[cfg(not(any(test, feature = "testing")))]
    let cache = crate::storage_recovery::open(identity_cache_root(), binding, "identity-cache")?;
    #[cfg(any(test, feature = "testing"))]
    let cache = SecureStore::open_with_key(identity_cache_root(), binding, [0x6b; 32])?;
    let _ = CACHE.set(cache.clone());
    Ok(CACHE.get().cloned().unwrap_or(cache))
}

pub(super) fn invalidate_identity_cache() {
    if let Ok(cache) = identity_cache() {
        let _ = cache.remove(CACHE_KEY);
        return;
    }
    let root = identity_cache_root();
    let parent = root.join("verified");
    let target = parent.join("identity.json");
    for path in [&root, &parent, &target] {
        let Ok(metadata) = std::fs::symlink_metadata(path) else {
            return;
        };
        if metadata.file_type().is_symlink() {
            return;
        }
    }
    if std::fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.is_file()) {
        let _ = std::fs::remove_file(target);
    }
}

pub(crate) fn clear_identity_cache() -> anyhow::Result<()> {
    identity_cache()?.remove(CACHE_KEY)
}

fn fingerprint(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub(super) fn cache_verified_identity(
    store: &SecureStore,
    token: &str,
    binding: &crate::storage::StorageBinding,
    now_ms: u64,
) -> anyhow::Result<()> {
    let Some(token_expires_at_ms) =
        crate::provision::decode_expiry(token).map(|value| value.saturating_mul(1000))
    else {
        return Ok(());
    };
    store.write_json(
        CACHE_KEY,
        &CachedIdentity {
            bearer_fingerprint: fingerprint(token),
            binding: binding.clone(),
            token_expires_at_ms,
            verified_at_ms: now_ms,
        },
    )
}

fn cached_identity(
    store: &SecureStore,
    token: &str,
    console: &AdminConsole,
    bound_deployment: Option<&str>,
    now_ms: u64,
) -> anyhow::Result<Option<crate::storage::StorageBinding>> {
    let Some(bound_deployment) = bound_deployment else {
        return Ok(None);
    };
    let Some(cached) = store.read_json::<CachedIdentity>(CACHE_KEY)? else {
        return Ok(None);
    };
    if cached.binding.tenant_id != bound_deployment
        || cached.bearer_fingerprint != fingerprint(token)
        || cached.token_expires_at_ms <= now_ms
        || cached.verified_at_ms > now_ms
        || now_ms.saturating_sub(cached.verified_at_ms) > MAX_OFFLINE_AGE_MS
        || cached.binding.issuer != console.url()
    {
        return Ok(None);
    }
    Ok(Some(crate::storage::StorageBinding {
        issuer: console.url().to_string(),
        ..cached.binding
    }))
}

#[derive(Debug, Eq, PartialEq)]
pub(super) enum IdentityFailure {
    Unavailable,
    Unauthorized,
    UntrustedConsole,
    DeploymentMismatch { console_host: String },
    Revoked,
    EnrolledDeviceRequired,
    DeviceNotRecognised,
}

pub(super) fn offline_binding(
    verification: Result<crate::storage::StorageBinding, RuntimeIdentityError>,
    cache: Option<&SecureStore>,
    token: &str,
    console: &AdminConsole,
    bound_deployment: Option<&str>,
    now_ms: u64,
) -> Result<crate::storage::StorageBinding, IdentityFailure> {
    match verification {
        Ok(binding) => Ok(binding),
        Err(RuntimeIdentityError::Connectivity) => cache
            .and_then(|store| cached_identity(store, token, console, bound_deployment, now_ms).ok())
            .flatten()
            .ok_or(IdentityFailure::Unavailable),
        Err(RuntimeIdentityError::Rejected(_)) => Err(IdentityFailure::Unauthorized),
        Err(RuntimeIdentityError::UntrustedConsole(_)) => Err(IdentityFailure::UntrustedConsole),
        Err(RuntimeIdentityError::DeploymentMismatch { console_host }) => {
            Err(IdentityFailure::DeploymentMismatch { console_host })
        }
        Err(RuntimeIdentityError::TrustUnavailable) => Err(IdentityFailure::Unavailable),
        Err(RuntimeIdentityError::Revoked) => Err(IdentityFailure::Revoked),
        Err(RuntimeIdentityError::EnrolledDeviceRequired) => {
            Err(IdentityFailure::EnrolledDeviceRequired)
        }
        Err(RuntimeIdentityError::DeviceNotRecognised) => Err(IdentityFailure::DeviceNotRecognised),
    }
}

pub(crate) fn device_not_recognised_response(console_host: Option<String>) -> Response {
    let error = crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::DeviceNotRecognised)
        .with_message(crate::enrollment::managed::DEVICE_NOT_RECOGNISED_MESSAGE);
    match console_host {
        Some(host) => error.with_detail("consoleHost", serde_json::Value::String(host)),
        None => error,
    }
    .into_response()
}

pub(super) fn deployment_mismatch_response(console_host: &str) -> Response {
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::DeploymentMismatch)
        .with_message(crate::deployment_binding::DEPLOYMENT_MISMATCH_MESSAGE)
        .with_detail(
            "consoleHost",
            serde_json::Value::String(console_host.to_string()),
        )
        .into_response()
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
