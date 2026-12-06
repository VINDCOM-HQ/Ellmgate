use std::time::Duration;

use serde::Deserialize;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

const DEPLOYMENT_PATH: &str = "/internal/v1/gateway/deployment";

#[derive(Debug, Clone, Copy)]
pub struct Backoff {
    pub first: Duration,
    pub ceiling: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self {
            first: Duration::from_secs(1),
            ceiling: Duration::from_secs(30),
        }
    }
}

impl Backoff {
    #[must_use]
    pub fn delay(&self, attempt: u32) -> Duration {
        let factor = 2u32.saturating_pow(attempt.min(16));
        self.first.saturating_mul(factor).min(self.ceiling)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum DeploymentTenantError {
    #[error(
        "the admin console rejected the gateway service token ({0}); check GATEWAY_TO_CONSOLE_TOKEN matches on both sides"
    )]
    Rejected(reqwest::StatusCode),
    #[error("stopped waiting for the admin console deployment tenant")]
    Cancelled,
}

enum Lookup {
    Found(uuid::Uuid),
    NotConfigured,
    Unreachable,
    Rejected(reqwest::StatusCode),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Deployment {
    pub(crate) tenant_id: uuid::Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Envelope {
    pub(crate) data: Deployment,
}

async fn lookup(http: &reqwest::Client, base_url: &str, bearer: &str) -> Lookup {
    let response =
        match crate::request_correlation::house(http.get(format!("{base_url}{DEPLOYMENT_PATH}")))
            .header("authorization", bearer)
            .send()
            .await
        {
            Ok(response) => response,
            Err(_) => return Lookup::Unreachable,
        };
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Lookup::Rejected(status);
    }
    if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
        return Lookup::NotConfigured;
    }
    if !status.is_success() {
        return Lookup::Unreachable;
    }
    match response.json::<Envelope>().await {
        Ok(envelope) if !envelope.data.tenant_id.is_nil() => Lookup::Found(envelope.data.tenant_id),
        _ => Lookup::NotConfigured,
    }
}

pub async fn wait_for_deployment_tenant(
    http: &reqwest::Client,
    base_url: &str,
    bearer: &str,
    backoff: Backoff,
    cancel: &CancellationToken,
) -> Result<uuid::Uuid, DeploymentTenantError> {
    let mut attempt = 0u32;
    loop {
        match lookup(http, base_url, bearer).await {
            Lookup::Found(tenant) => {
                if attempt > 0 {
                    info!("admin console deployment tenant is configured; continuing startup");
                }
                return Ok(tenant);
            }
            Lookup::Rejected(status) => return Err(DeploymentTenantError::Rejected(status)),
            Lookup::NotConfigured => warn!(
                "waiting for the admin console first-run setup: no deployment tenant yet (open the admin console /setup page)"
            ),
            Lookup::Unreachable => warn!("waiting for the admin console to become reachable"),
        }
        let delay = backoff.delay(attempt);
        attempt = attempt.saturating_add(1);
        tokio::select! {
            _ = cancel.cancelled() => return Err(DeploymentTenantError::Cancelled),
            _ = tokio::time::sleep(delay) => {}
        }
    }
}

#[cfg(test)]
#[path = "deployment_tenant_tests.rs"]
mod tests;
