use std::time::Duration;

use serde_json::Value;

use crate::AppState;
use crate::config_signature;
use crate::config_trust::{self, CommitError, Resolution};
use crate::enrollment::anchor::CommitRefused;
use crate::enrollment::console::{AdminConsole, managed_dir};
use crate::enrollment::managed::Refusal;
use crate::provision::verify::{BootstrapCheck, check_bootstrap, now_seconds, signature_header};
use crate::provision::{BOOTSTRAP_PATH, BOOTSTRAP_TIMEOUT_SECS};

fn non_empty_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
}

pub(crate) async fn verify_runtime_identity(
    state: &AppState,
    console: &AdminConsole,
    bearer: &str,
    resolution: &Resolution,
    fresh_sign_in: bool,
) -> Result<crate::storage::StorageBinding, RuntimeIdentityError> {
    let base_url = console.url();
    let url = (|| -> anyhow::Result<reqwest::Url> {
        let url = reqwest::Url::parse(base_url)?;
        anyhow::ensure!(
            url.username().is_empty() && url.password().is_none(),
            "Invalid console URL"
        );
        anyhow::ensure!(
            url.scheme() == "https"
                || (url.scheme() == "http"
                    && url
                        .host_str()
                        .is_some_and(crate::auth::is_loopback_authority)),
            "Identity verification requires HTTPS"
        );
        Ok(url)
    })()
    .map_err(RuntimeIdentityError::Rejected)?;
    let mut proof =
        crate::enrollment::managed::identity_proof(console, resolution.anchor.as_ref(), bearer)
            .await;
    let (response, nonce) = loop {
        let nonce = config_signature::new_nonce().ok_or_else(|| {
            RuntimeIdentityError::Rejected(anyhow::anyhow!("Could not create a request nonce"))
        })?;
        let request = crate::provision::with_config_contract(crate::house_headers::house(
            state.client.post(format!("{base_url}{BOOTSTRAP_PATH}")),
        ))
        .bearer_auth(bearer)
        .header("Accept", "application/json")
        .header(config_signature::NONCE_HEADER, &nonce)
        .timeout(Duration::from_secs(BOOTSTRAP_TIMEOUT_SECS))
        .header("Content-Type", "application/json")
        .body(crate::device_api::bootstrap::BootstrapRequest::new(fresh_sign_in).body());
        let response = crate::enrollment::managed::attach(request, proof.as_ref())
            .send()
            .await
            .map_err(|_| RuntimeIdentityError::Connectivity)?;
        if response.url().origin() != url.origin() {
            return Err(RuntimeIdentityError::Rejected(anyhow::anyhow!(
                "Identity response changed origin"
            )));
        }
        if response.status().is_server_error() {
            return Err(RuntimeIdentityError::Connectivity);
        }
        if response.status().is_success() {
            break (response, nonce);
        }
        let had_proof = proof.is_some();
        match crate::enrollment::managed::refusal(response, proof.take()).await {
            Refusal::Revoked => return Err(RuntimeIdentityError::Revoked),
            Refusal::EnrolledDeviceRequired => {
                return Err(RuntimeIdentityError::EnrolledDeviceRequired);
            }
            Refusal::DeviceNotRecognised => {
                return Err(RuntimeIdentityError::DeviceNotRecognised);
            }
            Refusal::UserKeyRevoked | Refusal::UserKeyRejected if had_proof => {}
            Refusal::Other | Refusal::UserKeyRevoked | Refusal::UserKeyRejected => {
                return Err(RuntimeIdentityError::Rejected(anyhow::anyhow!(
                    "Identity rejected"
                )));
            }
        }
    };
    let signature = signature_header(response.headers());
    let raw = response
        .text()
        .await
        .map_err(|_| RuntimeIdentityError::Connectivity)?;
    let data: Value =
        serde_json::from_str(&raw).map_err(|error| RuntimeIdentityError::Rejected(error.into()))?;
    let verified = check_bootstrap(BootstrapCheck {
        anchor: resolution.anchor.as_ref(),
        expected_deployment: resolution.expected_deployment.as_deref(),
        allow_first_use: resolution.first_use_allowed,
        header: signature.as_deref(),
        raw: &raw,
        data: &data,
        nonce: &nonce,
        now: now_seconds(),
    })
    .map_err(|failure| identity_error(console, failure))?;
    config_trust::commit_verified(console, resolution.anchor.clone(), verified.anchor)
        .await
        .map_err(|error| commit_error(console, error))?;
    identity_binding(console, &data).map_err(RuntimeIdentityError::Rejected)
}

pub(crate) async fn resolve_runtime_trust(
    console: &AdminConsole,
) -> Result<Resolution, RuntimeIdentityError> {
    config_trust::resolve_anchor(console, managed_dir())
        .await
        .map_err(|_| {
            RuntimeIdentityError::UntrustedConsole(String::from(
                "The pinned config signing key could not be read on this device.",
            ))
        })
}

fn commit_error(console: &AdminConsole, error: CommitError) -> RuntimeIdentityError {
    match error {
        CommitError::Refused(CommitRefused::DeploymentChanged) => {
            identity_error(console, config_signature::Failure::DeploymentMismatch)
        }
        CommitError::Refused(CommitRefused::Superseded) => RuntimeIdentityError::TrustUnavailable,
        CommitError::Storage(_) => RuntimeIdentityError::TrustUnavailable,
    }
}

pub(crate) const DEPLOYMENT_MISMATCH_MESSAGE: &str =
    "This device is enrolled to a different Ellmgate deployment. Ask IT to re-enrol it.";

pub(crate) fn deployment_mismatch_message(console_host: &str) -> String {
    format!(
        "This device is enrolled to a different Ellmgate deployment ({console_host}). Ask IT to re-enrol it."
    )
}

pub(crate) fn log_deployment_mismatch() {
    tracing::warn!(
        event = "deployment_mismatch",
        outcome = "refused",
        "the admin console answered for a different deployment than the one this device is enrolled to"
    );
}

fn identity_error(
    console: &AdminConsole,
    failure: config_signature::Failure,
) -> RuntimeIdentityError {
    match failure {
        config_signature::Failure::DeploymentMismatch => {
            log_deployment_mismatch();
            RuntimeIdentityError::DeploymentMismatch {
                console_host: console.host(),
            }
        }
        other => RuntimeIdentityError::UntrustedConsole(other.message().to_string()),
    }
}

#[derive(Debug)]
pub(crate) enum RuntimeIdentityError {
    Connectivity,
    Rejected(anyhow::Error),
    UntrustedConsole(String),
    DeploymentMismatch { console_host: String },
    TrustUnavailable,
    Revoked,
    EnrolledDeviceRequired,
    DeviceNotRecognised,
}

impl std::fmt::Display for RuntimeIdentityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Connectivity => f.write_str("the admin console could not be reached"),
            Self::Rejected(error) => write!(f, "the admin console rejected the identity: {error}"),
            Self::UntrustedConsole(reason) => {
                write!(f, "the admin console response is not trusted: {reason}")
            }
            Self::DeploymentMismatch { console_host } => {
                f.write_str(&deployment_mismatch_message(console_host))
            }
            Self::TrustUnavailable => f.write_str(
                "the pinned config signing key changed or could not be stored; retry the sign-in",
            ),
            Self::Revoked => f.write_str("the admin console revoked this device's enrolment"),
            Self::EnrolledDeviceRequired => {
                f.write_str("the admin console requires an enrolled device")
            }
            Self::DeviceNotRecognised => {
                f.write_str("the admin console does not recognise this device's enrolment")
            }
        }
    }
}

fn identity_binding(
    console: &AdminConsole,
    data: &Value,
) -> anyhow::Result<crate::storage::StorageBinding> {
    let tenant = data
        .get("tenant")
        .ok_or_else(|| anyhow::anyhow!("Missing deployment"))?;
    let user = data
        .get("user")
        .ok_or_else(|| anyhow::anyhow!("Missing user"))?;
    anyhow::ensure!(
        tenant.get("enabled").and_then(Value::as_bool) == Some(true),
        "Deployment disabled"
    );
    anyhow::ensure!(
        user.get("enabled").and_then(Value::as_bool) == Some(true),
        "User disabled"
    );
    let tenant_id = non_empty_string(tenant, "id")
        .ok_or_else(|| anyhow::anyhow!("Missing deployment identity"))?;
    let subject =
        non_empty_string(user, "id").ok_or_else(|| anyhow::anyhow!("Missing user identity"))?;
    Ok(crate::storage::StorageBinding {
        tenant_id,
        issuer: console.url().to_owned(),
        subject,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_deployment_mismatch_names_the_console_host_and_the_remedy() {
        assert_eq!(
            deployment_mismatch_message("console.example.com"),
            "This device is enrolled to a different Ellmgate deployment (console.example.com). Ask IT to re-enrol it."
        );
        let console = AdminConsole::parse("https://Console.Example.com:8443/").unwrap();
        let error = identity_error(&console, config_signature::Failure::DeploymentMismatch);
        assert!(matches!(
            &error,
            RuntimeIdentityError::DeploymentMismatch { console_host } if console_host == "console.example.com:8443"
        ));
        assert!(error.to_string().contains("different Ellmgate deployment"));
        assert!(matches!(
            identity_error(&console, config_signature::Failure::UnknownKey),
            RuntimeIdentityError::UntrustedConsole(_)
        ));
        assert!(matches!(
            commit_error(
                &console,
                CommitError::Refused(CommitRefused::DeploymentChanged)
            ),
            RuntimeIdentityError::DeploymentMismatch { .. }
        ));
        assert!(matches!(
            commit_error(&console, CommitError::Refused(CommitRefused::Superseded)),
            RuntimeIdentityError::TrustUnavailable
        ));
        assert!(matches!(
            commit_error(&console, CommitError::Storage(anyhow::anyhow!("io"))),
            RuntimeIdentityError::TrustUnavailable
        ));
    }

    #[test]
    fn binds_only_enabled_explicit_deployment_and_user() {
        let data = json!({"tenant":{"id":"configured-deployment","enabled":true},"user":{"id":"user-1","enabled":true}});
        let console = AdminConsole::parse("HTTPS://Console.Example:443/").unwrap();
        let binding = identity_binding(&console, &data).unwrap();
        assert_eq!(binding.tenant_id, "configured-deployment");
        assert_eq!(binding.subject, "user-1");
        assert_eq!(binding.issuer, "https://console.example");
        for invalid in [
            json!({"tenant":{"id":"configured-deployment","enabled":true}}),
            json!({"tenant":{"id":"configured-deployment","enabled":true},"user":{"id":"","enabled":true}}),
            json!({"tenant":{"id":"configured-deployment","enabled":true},"user":{"id":"user-1","enabled":false}}),
            json!({"tenant":{"id":"foreign-deployment","enabled":false},"user":{"id":"user-1","enabled":true}}),
        ] {
            assert!(identity_binding(&console, &invalid).is_err());
        }
    }
}
