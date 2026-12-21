#[cfg(test)]
mod confirm_tests;
mod device;
mod etag;
#[cfg(test)]
mod events_tests;
mod format_status;
mod outcome;
#[cfg(target_os = "linux")]
mod overlay;
#[cfg(test)]
mod persona_colour_tests;
#[cfg(test)]
#[path = "provision/support_tests.rs"]
mod test_support;
mod transform;
pub(crate) mod verify;
mod write;

use std::path::Path;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use base64::Engine;
use ellmgate_engine_config::ManagedConfigV2;
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::config_signature::{self, Failure, TrustAnchor};
use crate::config_trust::{self, Bound, CommitError, Committed, Resolution};
use crate::enrollment::anchor::CommitRefused;
use crate::enrollment::console::{
    AdminConsole, managed_dir, provisioned_dir, resolve_admin_console,
};
use crate::enrollment::managed;
use crate::enrollment::protocol::ProofPurpose;
use crate::enrollment::user_key::{device_cert_header, refresh_device_cert};

pub(crate) use etag::forget_config_etag;
use etag::{ConfigValidator, cached_config_etag, store_config_etag};
pub use format_status::{CONFIG_FORMAT_UNSUPPORTED, ENGINE_UPDATE_REQUIRED, config_format_status};
use format_status::{mark_engine_update_required, mark_format_supported, mark_format_unsupported};
#[cfg(test)]
pub(crate) use outcome::ProvisionFailure;
pub(crate) use outcome::Provisioned;
pub(crate) use outcome::cached_config_is_stale_in;
use outcome::{
    blocked_failure, configured_console, finish_with_reason, provision_cached, provision_counts,
    provision_failure, provision_success, reason_for_status, resolution_failure,
};
#[cfg(target_os = "linux")]
pub use overlay::{OverlayInput, overlay_from_parts};
use transform::web_pack_policy;
use verify::{
    BootstrapCheck, Rejected, check_bootstrap, check_config, log_rejected, now_seconds,
    signature_header, typed_bootstrap, typed_config,
};
#[cfg(test)]
pub(crate) use write::write_meta;
use write::{ConfigBinding, remove_cached_config_in, write_all};
pub(crate) use write::{
    config_bound_to, config_enrollment_matches, ensure_managed_dir, is_engine_cache,
    meta_format_supported, read_config_meta, secure_dir_mode, secure_file_mode, write_secure_file,
};

const CONFIG_META_FILE: &str = ".config-meta";
const CONFIG_FILE: &str = "ellmgate.json";
const CONFIG_SIG_FILE: &str = "ellmgate.json.sig";
const MODEL_PRICING_FILE: &str = ".model-pricing";
const RETIRED_SECURITY_CONFIG_FILE: &str = "security-config.json";
const ELLMGATE_APP_NAME: &str = "Ellmgate";
pub(crate) const BOOTSTRAP_PATH: &str = "/api/v1/device/bootstrap";
const CONFIG_PATH: &str = "/api/v1/device/config";
pub(crate) const BOOTSTRAP_TIMEOUT_SECS: u64 = 12;
const DEFAULT_OFFLINE_GRACE_HOURS: u64 = 24;
const DEFAULT_CONFIG_TTL_HOURS: u64 = 72;

fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

pub(crate) use ellmgate_local_storage::device_key::MacPurpose;

pub(crate) fn hmac_verify(purpose: MacPurpose, content: &str, signature: &str, key: &str) -> bool {
    ellmgate_local_storage::device_key::purpose_mac_hex(key, purpose, content)
        .is_some_and(|expected| constant_time_eq(&expected, signature))
}

pub fn decode_claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .ok()?;
    serde_json::from_slice(&decoded).ok()
}

pub(crate) fn decode_expiry(token: &str) -> Option<u64> {
    let value = decode_claims(token)?;
    value.get("exp").and_then(|exp| {
        exp.as_u64()
            .or_else(|| exp.as_f64().map(|seconds| seconds as u64))
    })
}

pub(crate) fn read_bearer() -> Option<String> {
    crate::runtime_auth::bearer()
}

const UNREADABLE_ANCHOR: &str =
    "The pinned config signing key could not be read from the operating-system credential store.";
const UNSTORABLE_ANCHOR: &str =
    "Could not persist the pinned config signing key in the operating-system credential store.";

fn verification_failure(console: &AdminConsole, failure: Failure) -> Provisioned {
    match failure {
        Failure::DeploymentMismatch => {
            crate::deployment_binding::log_deployment_mismatch();
            provision_failure(
                &crate::deployment_binding::deployment_mismatch_message(&console.host()),
                "deployment-mismatch",
            )
        }
        other => provision_failure(other.message(), "integrity"),
    }
}

fn config_binding(anchor: &TrustAnchor) -> Option<ConfigBinding> {
    Some(ConfigBinding {
        deployment_id: anchor.deployment_id.clone()?,
        enrollment_id: anchor
            .pinned_from
            .as_ref()
            .and_then(|pinned| pinned.enrollment_id.clone()),
    })
}

struct TrustedWrite {
    binding: ConfigBinding,
    expected: Bound,
    generation: u64,
}

const TRUST_CHANGED: &str =
    "This device's trust changed while contacting the admin console; try again.";
static CONFIG_WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn commit_failure(console: &AdminConsole, error: &CommitError) -> Provisioned {
    match error {
        CommitError::Refused(CommitRefused::DeploymentChanged) => {
            verification_failure(console, Failure::DeploymentMismatch)
        }
        CommitError::Refused(CommitRefused::Superseded) => {
            provision_failure(TRUST_CHANGED, "trust-changed")
        }
        CommitError::Storage(_) => provision_failure(UNSTORABLE_ANCHOR, "integrity"),
    }
}

fn trusted_write(committed: &Committed) -> Result<TrustedWrite, Provisioned> {
    let binding = config_binding(&committed.anchor)
        .ok_or_else(|| provision_failure(UNSTORABLE_ANCHOR, "integrity"))?;
    Ok(TrustedWrite {
        binding,
        expected: committed.bound(),
        generation: committed.generation,
    })
}

async fn commit_and_bind(
    console: &AdminConsole,
    basis: Option<TrustAnchor>,
    verified: TrustAnchor,
) -> Result<TrustedWrite, Provisioned> {
    let committed = config_trust::commit_verified(console, basis, verified)
        .await
        .map_err(|error| commit_failure(console, &error))?;
    trusted_write(&committed)
}

fn write_then_confirm(
    dir: &Path,
    data: &Value,
    typed: &ManagedConfigV2,
    binding: &ConfigBinding,
    nonce: Option<&str>,
    confirm: impl FnOnce() -> anyhow::Result<bool>,
) -> Result<(), Provisioned> {
    let _writing = CONFIG_WRITES.lock().map_err(|_| {
        provision_failure("The configuration write state is unavailable.", "integrity")
    })?;
    if let Err(error) = write_all(dir, data, typed, binding, nonce) {
        return Err(finish_with_reason(
            &error,
            "unreachable",
            Some(&binding.deployment_id),
        ));
    }
    match confirm() {
        Ok(true) => {
            mark_format_supported();
            crate::denial_tracker::forget_policy_denials();
            crate::managed_log_level::apply(typed.logging.as_ref());
            crate::event_hub::publish_provision_updated();
            Ok(())
        }
        Ok(false) => Err(provision_failure(TRUST_CHANGED, "trust-changed")),
        Err(_) => {
            let _ = remove_cached_config_in(dir);
            Err(provision_failure(UNREADABLE_ANCHOR, "integrity"))
        }
    }
}

async fn write_if_trust_unchanged(
    console: &AdminConsole,
    data: &Value,
    typed: ManagedConfigV2,
    trusted: TrustedWrite,
    nonce: &str,
) -> Result<(), Provisioned> {
    let Some(dir) = provisioned_dir() else {
        return Err(finish_with_reason(
            "Managed config directory resolves to a forbidden path.",
            "unreachable",
            Some(&trusted.binding.deployment_id),
        ));
    };
    let console = console.clone();
    let data = data.clone();
    let cleanup = dir.clone();
    let nonce = nonce.to_owned();
    let written = crate::blocking::spawn_blocking(move || {
        write_then_confirm(&dir, &data, &typed, &trusted.binding, Some(&nonce), || {
            config_trust::confirm_binding_now(
                &console,
                &trusted.expected,
                trusted.generation,
                &|| remove_cached_config_in(&dir),
            )
        })
    })
    .await;
    written.unwrap_or_else(|_| {
        let _ = remove_cached_config_in(&cleanup);
        Err(provision_failure(UNREADABLE_ANCHOR, "integrity"))
    })
}

pub(crate) async fn run_provision(state: &AppState) -> Provisioned {
    let console = match configured_console(resolve_admin_console()) {
        Ok(console) => console,
        Err(failure) => return failure,
    };
    let base_url = console.url();
    let resolution = match config_trust::resolve_anchor(&console, managed_dir()).await {
        Ok(resolution) => resolution,
        Err(error) => return resolution_failure(&error),
    };
    let Some(bearer) = read_bearer() else {
        return provision_failure("Not signed in.", "unauthenticated");
    };
    let bound = resolution.bound_deployment();
    let proof = match managed::request_proof(
        &console,
        ProofPurpose::Bootstrap,
        resolution.anchor.as_ref(),
        Some(&bearer),
    )
    .await
    {
        Ok(proof) => proof,
        Err(blocked) => return blocked_failure(blocked),
    };

    let Some(nonce) = config_signature::new_nonce() else {
        return provision_failure("Could not create a request nonce.", "integrity");
    };
    let url = format!("{base_url}{BOOTSTRAP_PATH}");
    let fresh_sign_in = crate::session_timeout::fresh_interactive_sign_in(crate::clock::now_ms());
    let request = crate::provision::with_config_contract(crate::house_headers::house(
        state.client.post(&url),
    ))
    .header("Authorization", format!("Bearer {bearer}"))
    .header("Accept", "application/json")
    .header(config_signature::NONCE_HEADER, &nonce)
    .timeout(Duration::from_secs(BOOTSTRAP_TIMEOUT_SECS))
    .header("Content-Type", "application/json")
    .body(crate::device_api::bootstrap::BootstrapRequest::new(fresh_sign_in).body());
    let response = managed::attach(request, proof.as_ref()).send().await;

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            if error.is_timeout() {
                return finish_with_reason(
                    "Timed out contacting the admin console.",
                    "timeout",
                    bound,
                );
            }
            return finish_with_reason("Could not reach the admin console.", "unreachable", bound);
        }
    };

    let status = response.status();
    if !status.is_success() {
        if let Some(refused) = device::enrolment_refusal(response, proof).await {
            return refused;
        }
        let code = status.as_u16();
        return finish_with_reason(
            &format!("Bootstrap failed: {code}"),
            reason_for_status(code),
            bound,
        );
    }

    let signature = signature_header(response.headers());
    let device_cert = device_cert_header(response.headers());

    let Ok(raw) = response.text().await else {
        return finish_with_reason(
            "Could not read the admin console response.",
            "unreachable",
            bound,
        );
    };

    let Ok(data) = serde_json::from_str::<Value>(&raw) else {
        return finish_with_reason(
            "The admin console response was not valid JSON.",
            "unreachable",
            bound,
        );
    };

    let verified = match check_bootstrap(BootstrapCheck {
        anchor: resolution.anchor.as_ref(),
        expected_deployment: resolution.expected_deployment.as_deref(),
        allow_first_use: resolution.first_use_allowed,
        header: signature.as_deref(),
        raw: &raw,
        data: &data,
        nonce: &nonce,
        now: now_seconds(),
    }) {
        Ok(verified) => verified,
        Err(failure) => return verification_failure(&console, failure),
    };
    let body = match typed_bootstrap(&data) {
        Ok(body) => body,
        Err(rejected) => return refused_body(&rejected),
    };
    let data = canonical(&body);
    if verified.pinned_now {
        tracing::info!(kid = %verified.envelope.kid, "pinned the console config signing key on first trusted bootstrap");
    }
    let signed_user = verified.envelope.user_id.clone();
    let elevated = body.config.elevated_execution.clone();
    let trusted = match commit_and_bind(&console, resolution.anchor.clone(), verified.anchor).await
    {
        Ok(trusted) => trusted,
        Err(failure) => return failure,
    };
    let deployment = trusted.binding.deployment_id.clone();

    let web_packs = web_pack_policy(body.config.web_search.as_ref());
    if let Err(failure) =
        write_if_trust_unchanged(&console, &data, body.config, trusted, &nonce).await
    {
        return failure;
    }
    if let Some(dir) = provisioned_dir() {
        crate::elevated_execution::grant::retain(
            &dir,
            &crate::elevated_execution::grant::Retain {
                typ: crate::elevated_execution::grant::RetainedTyp::Bootstrap,
                header: signature.as_deref(),
                body: &raw,
                nonce: &nonce,
                subject: &signed_user,
                device_key_thumbprint: proof.as_ref().map(managed::AttachedProof::thumbprint),
                section: elevated.as_ref(),
            },
        );
    }
    refresh_device_cert(&console, device_cert, device::bootstrap_subject(&data)).await;
    crate::session_timeout::apply_bootstrap_policy(
        state,
        &console,
        &deployment,
        data.get("tenant"),
    )
    .await;
    crate::web_category_packs::sync_after_provision(&state.client, web_packs.as_ref()).await;

    let (license_blocked_reason, approved_models, enabled_providers) = provision_counts(&data);
    provision_success(license_blocked_reason, approved_models, enabled_providers)
}

pub(crate) fn remove_cached_config() -> anyhow::Result<()> {
    match provisioned_dir() {
        Some(dir) => remove_cached_config_in(&dir),
        None => Ok(()),
    }
}

fn bound_meta(dir: &Path, deployment_id: &str) -> Option<Value> {
    read_config_meta(dir).filter(|meta| config_bound_to(meta, deployment_id))
}

fn validator_matches_meta(
    meta: &Value,
    binding: &ConfigBinding,
    validator: &ConfigValidator,
) -> bool {
    meta.get("configNonce").and_then(Value::as_str) == Some(validator.nonce.as_str())
        && meta.get("enrollmentId").and_then(Value::as_str) == binding.enrollment_id.as_deref()
        && outcome::allows_conditional_refresh(
            meta,
            Some(&binding.deployment_id),
            crate::clock::now_ms(),
        )
}

fn validator_is_current(
    dir: &Path,
    binding: Option<&ConfigBinding>,
    validator: &ConfigValidator,
) -> bool {
    let Ok(_writes) = CONFIG_WRITES.try_lock() else {
        return false;
    };
    binding.is_some_and(|binding| {
        read_config_meta(dir).is_some_and(|meta| validator_matches_meta(&meta, binding, validator))
    })
}

pub(crate) async fn run_config_refresh(state: &AppState) -> Provisioned {
    let console = match configured_console(resolve_admin_console()) {
        Ok(console) => console,
        Err(failure) => return failure,
    };
    let base_url = console.url();
    let Some(dir) = provisioned_dir() else {
        return provision_failure(
            "Managed config directory resolves to a forbidden path.",
            "no-config",
        );
    };
    let anchor = match config_trust::resolve_anchor(&console, managed_dir()).await {
        Ok(Resolution {
            anchor: Some(anchor),
            ..
        }) => anchor,
        Ok(_) => {
            return provision_failure(
                "No config signing key pinned yet -- run the initial bootstrap first.",
                "integrity",
            );
        }
        Err(error) => return resolution_failure(&error),
    };
    let Some(bearer) = read_bearer() else {
        return provision_failure("Not signed in.", "unauthenticated");
    };
    let bound = anchor.deployment_id.clone();
    let proof =
        match managed::request_proof(&console, ProofPurpose::Config, Some(&anchor), Some(&bearer))
            .await
        {
            Ok(proof) => proof,
            Err(blocked) => return blocked_failure(blocked),
        };
    let Some(nonce) = config_signature::new_nonce() else {
        return provision_failure("Could not create a request nonce.", "integrity");
    };

    let url = format!("{base_url}{CONFIG_PATH}");
    let mut request =
        crate::provision::with_config_contract(crate::house_headers::house(state.client.get(&url)))
            .header("Authorization", format!("Bearer {bearer}"))
            .header("Accept", "application/json")
            .header(config_signature::NONCE_HEADER, &nonce)
            .timeout(Duration::from_secs(BOOTSTRAP_TIMEOUT_SECS));
    let binding = config_binding(&anchor);
    let validator = cached_config_etag()
        .filter(|validator| validator_is_current(&dir, binding.as_ref(), validator));
    if let Some(validator) = &validator {
        request = request.header("If-None-Match", &validator.etag);
    }

    let response = match managed::attach(request, proof.as_ref()).send().await {
        Ok(response) => response,
        Err(error) => {
            if error.is_timeout() {
                return finish_with_reason(
                    "Timed out contacting the admin console.",
                    "timeout",
                    bound.as_deref(),
                );
            }
            return finish_with_reason(
                "Could not reach the admin console.",
                "unreachable",
                bound.as_deref(),
            );
        }
    };

    if response.status() == reqwest::StatusCode::NOT_MODIFIED {
        let confirmed_etag = response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|value| value.to_str().ok());
        if validator.as_ref().is_some_and(|validator| {
            Some(validator.etag.as_str()) == confirmed_etag
                && validator_is_current(&dir, binding.as_ref(), validator)
        }) {
            return provision_cached();
        }
        forget_config_etag();
        return provision_failure(
            "The admin console did not return a signed configuration when required. The next refresh will request it again.",
            "integrity",
        );
    }

    let status = response.status();
    if !status.is_success() {
        if let Some(refused) = device::enrolment_refusal(response, proof).await {
            return refused;
        }
        let code = status.as_u16();
        return finish_with_reason(
            &format!("Config fetch failed: {code}"),
            reason_for_status(code),
            bound.as_deref(),
        );
    }

    if crate::console_contract::record_reply(base_url, response.headers()) {
        crate::heartbeat::wake();
    }
    let new_etag = response
        .headers()
        .get("etag")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let signature = signature_header(response.headers());
    device::refresh_session_cert(state, &console, response.headers()).await;

    let Ok(raw) = response.text().await else {
        return finish_with_reason(
            "Could not read the admin console response.",
            "unreachable",
            bound.as_deref(),
        );
    };
    let Ok(flat) = serde_json::from_str::<Value>(&raw) else {
        return finish_with_reason(
            "The admin console response was not valid JSON.",
            "unreachable",
            bound.as_deref(),
        );
    };

    let verified = match check_config(
        Some(&anchor),
        signature.as_deref(),
        &raw,
        &flat,
        &nonce,
        now_seconds(),
    ) {
        Ok(verified) => verified,
        Err(failure) => return verification_failure(&console, failure),
    };
    let typed = match typed_config(&flat) {
        Ok(typed) => typed,
        Err(rejected) => return refused_body(&rejected),
    };
    let signed_user = verified.envelope.user_id.clone();
    let elevated = typed.elevated_execution.clone();
    let trusted = match commit_and_bind(&console, Some(anchor.clone()), verified.anchor).await {
        Ok(trusted) => trusted,
        Err(failure) => return failure,
    };

    let persisted_meta = bound_meta(&dir, &trusted.binding.deployment_id);
    let tenant = persisted_meta.as_ref().map(|meta| {
        json!({
            "id": meta.get("tenantId").cloned().unwrap_or(Value::Null),
        })
    });
    let mut wrapped = Map::new();
    if let Some(tenant) = tenant {
        wrapped.insert("tenant".into(), tenant);
    }
    wrapped.insert(
        "config".into(),
        serde_json::to_value(&typed).unwrap_or_else(|_| json!({})),
    );
    let data = Value::Object(wrapped);

    let web_packs = web_pack_policy(typed.web_search.as_ref());
    let session_timeouts = typed.session_timeouts;
    let deployment = trusted.binding.deployment_id.clone();
    if let Err(failure) = write_if_trust_unchanged(&console, &data, typed, trusted, &nonce).await {
        return failure;
    }
    crate::elevated_execution::grant::retain(
        &dir,
        &crate::elevated_execution::grant::Retain {
            typ: crate::elevated_execution::grant::RetainedTyp::Config,
            header: signature.as_deref(),
            body: &raw,
            nonce: &nonce,
            subject: &signed_user,
            device_key_thumbprint: proof.as_ref().map(managed::AttachedProof::thumbprint),
            section: elevated.as_ref(),
        },
    );
    if let Some(timeouts) = session_timeouts {
        crate::session_timeout::apply_config_timeouts(state, &console, &deployment, timeouts).await;
    }
    crate::web_category_packs::sync_after_provision(&state.client, web_packs.as_ref()).await;

    store_config_etag(new_etag.map(|etag| ConfigValidator { etag, nonce }));

    let (license_blocked_reason, approved_models, enabled_providers) = provision_counts(&data);
    provision_success(license_blocked_reason, approved_models, enabled_providers)
}

pub(crate) fn hmac_sign(purpose: MacPurpose, content: &str, key: &str) -> Option<String> {
    ellmgate_local_storage::device_key::purpose_mac_hex(key, purpose, content)
}

const FORMAT_UNSUPPORTED_MESSAGE: &str = "The admin console sent a configuration format this version of Ellmgate does not support. Update Ellmgate or the admin console.";
pub(crate) const ENGINE_UPDATE_REQUIRED_MESSAGE: &str =
    "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.";
const INVALID_CONFIG_MESSAGE: &str =
    "The admin console sent a configuration this version of Ellmgate could not accept.";

fn canonical(body: &ellmgate_engine_config::BootstrapBodyV2) -> Value {
    serde_json::to_value(body).unwrap_or_else(|_| json!({}))
}

pub(crate) fn retire_unsupported_cache(dir: &Path) {
    mark_format_unsupported();
    forget_config_etag();
    if remove_cached_config_in(dir).is_err() {
        tracing::warn!(
            event = "managed_config",
            outcome = "remove_failed",
            "a cached managed configuration in an unsupported format could not be removed"
        );
    }
}

pub(crate) const CONFIG_CONTRACT_HEADER: &str = "x-ellmgate-config-contract";

pub(crate) fn with_config_contract(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request.header(
        CONFIG_CONTRACT_HEADER,
        ellmgate_engine_config::ENGINE_CONTRACT.to_string(),
    )
}

fn refused_body(rejected: &Rejected) -> Provisioned {
    log_rejected(rejected);
    match rejected {
        Rejected::EngineUpdateRequired => {
            mark_engine_update_required();
            forget_config_etag();
            if remove_cached_config().is_err() {
                tracing::warn!(
                    event = "managed_config",
                    outcome = "remove_failed",
                    "the cached managed configuration could not be removed after a config that needs a newer engine"
                );
            }
            provision_failure(ENGINE_UPDATE_REQUIRED_MESSAGE, "engine-update-required")
        }
        Rejected::FormatUnsupported => {
            mark_format_unsupported();
            forget_config_etag();
            if remove_cached_config().is_err() {
                tracing::warn!(
                    event = "managed_config",
                    outcome = "remove_failed",
                    "the cached managed configuration could not be removed after an unsupported format"
                );
            }
            provision_failure(FORMAT_UNSUPPORTED_MESSAGE, "config-format-unsupported")
        }
        Rejected::Invalid(_) => provision_failure(INVALID_CONFIG_MESSAGE, "invalid-config"),
    }
}

fn provisioning_reply(outcome: Provisioned) -> axum::response::Response {
    use axum::response::IntoResponse;
    match outcome {
        Ok(result) => crate::api_v1::body::data_body(result).into_response(),
        Err(failure) => {
            let host = failure
                .names_the_console()
                .then(enrolled_console_host)
                .flatten();
            failure.api_error_for(host).into_response()
        }
    }
}

fn enrolled_console_host() -> Option<String> {
    crate::enrollment::console::resolve_admin_console()
        .ok()
        .flatten()
        .map(|console| console.host())
}

pub async fn provision(
    State(state): State<AppState>,
    _headers: HeaderMap,
    _body: Bytes,
) -> axum::response::Response {
    provisioning_reply(run_provision(&state).await)
}

pub async fn refresh(
    State(state): State<AppState>,
    _headers: HeaderMap,
    _body: Bytes,
) -> axum::response::Response {
    let outcome = run_config_refresh(&state).await;
    if outcome.is_ok() {
        crate::mcp_client::refresh_inventory(&state.client, true).await;
    }
    provisioning_reply(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hmac::{Hmac, Mac};
    use sha2::Sha256;

    type HmacSha256 = Hmac<Sha256>;

    #[test]
    fn hmac_verify_matches_reference_vector() {
        let key = "test-key";
        let content = "{\"a\":1}";
        let mut mac = HmacSha256::new_from_slice(key.as_bytes()).unwrap();
        mac.update(MacPurpose::ManagedConfig.label().as_bytes());
        mac.update(content.as_bytes());
        let sig = hex::encode(mac.finalize().into_bytes());
        assert!(hmac_verify(MacPurpose::ManagedConfig, content, &sig, key));
        assert!(!hmac_verify(
            MacPurpose::ManagedConfig,
            content,
            &sig,
            "wrong-key"
        ));
        assert!(!hmac_verify(
            MacPurpose::ManagedConfig,
            content,
            "deadbeef",
            key
        ));
    }

    #[test]
    fn a_mac_made_for_one_file_never_verifies_another() {
        let key = "test-key";
        let content = "{\"version\":1,\"state\":{}}";
        let state_mac = hmac_sign(MacPurpose::SandboxState, content, key).expect("mac");
        for other in [
            MacPurpose::ManagedConfig,
            MacPurpose::ConfigMeta,
            MacPurpose::AgentsMd,
        ] {
            assert!(!hmac_verify(other, content, &state_mac, key), "{other:?}");
        }
        assert!(hmac_verify(
            MacPurpose::SandboxState,
            content,
            &state_mac,
            key
        ));
        let unlabelled =
            ellmgate_local_storage::device_key::unlabelled_mac_hex(key, content).expect("mac");
        assert!(!hmac_verify(
            MacPurpose::SandboxState,
            content,
            &unlabelled,
            key
        ));
    }

    #[test]
    fn a_deployment_mismatch_is_reported_with_the_console_host_and_its_own_reason() {
        let console = AdminConsole::parse("https://console.example.com").unwrap();
        let mismatch = verification_failure(&console, Failure::DeploymentMismatch).unwrap_err();
        assert_eq!(mismatch.reason, "deployment-mismatch");
        assert_eq!(
            mismatch.message,
            "This device is enrolled to a different Ellmgate deployment (console.example.com). Ask IT to re-enrol it."
        );
        let untrusted = verification_failure(&console, Failure::UnknownKey).unwrap_err();
        assert_eq!(untrusted.reason, "integrity");
    }

    #[test]
    fn a_config_binding_records_the_deployment_and_enrolment_of_the_anchor() {
        let anchor = TrustAnchor {
            deployment_id: Some(String::from("deployment-a")),
            pinned_from: Some(crate::enrollment::anchor::PinnedFrom {
                enrollment_id: Some(String::from("44444444-4444-4444-8444-444444444444")),
                kid: String::from("k1_AAAAAAAAAAAAAAAA"),
                enrolled_at: Some(1),
            }),
            ..TrustAnchor::from_key(config_signature::PublicKey {
                kid: String::from("k1_AAAAAAAAAAAAAAAA"),
                public_key: "A".repeat(43),
            })
        };
        assert_eq!(
            config_binding(&anchor),
            Some(ConfigBinding {
                deployment_id: String::from("deployment-a"),
                enrollment_id: Some(String::from("44444444-4444-4444-8444-444444444444")),
            })
        );
        assert_eq!(
            config_binding(&TrustAnchor {
                deployment_id: None,
                ..anchor
            }),
            None
        );
    }

    #[test]
    fn commit_refusals_map_to_a_mismatch_or_a_retry_never_to_a_storage_failure() {
        let console = AdminConsole::parse("https://console.example.com").unwrap();
        let changed = commit_failure(
            &console,
            &CommitError::Refused(CommitRefused::DeploymentChanged),
        );
        assert_eq!(changed.unwrap_err().reason, "deployment-mismatch");
        let superseded = commit_failure(&console, &CommitError::Refused(CommitRefused::Superseded));
        assert_eq!(superseded.unwrap_err().reason, "trust-changed");
        let storage = commit_failure(&console, &CommitError::Storage(anyhow::anyhow!("io")));
        assert_eq!(storage.unwrap_err().reason, "integrity");
    }

    #[test]
    fn jwt_expiry_is_decoded_from_the_claims() {
        let far_future =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"exp":9999999999}"#);
        assert_eq!(
            decode_expiry(&format!("header.{far_future}.signature")),
            Some(9_999_999_999)
        );
        assert_eq!(decode_expiry("not-a-jwt"), None);
    }
}
