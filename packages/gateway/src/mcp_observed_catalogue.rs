use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use redis::aio::ConnectionManager;
use tracing::{debug, warn};

use crate::admin::AdminClient;
use crate::ids::{TenantId, UserId};
use crate::mcp::McpObservedCatalogue;
use gateway_core::admin::ObservedMcpCatalogueSubmission;

pub const MCP_OBSERVED_CATALOGUE_WINDOW_SECS: i64 = 6 * 60 * 60;

pub const MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE: u32 = 12;

const GLOBAL_KEY_TTL_SECS: i64 = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObservedCatalogueClaim {
    Granted,
    AlreadySubmitted,
    GlobalBudgetSpent,
    Unavailable,
}

#[must_use]
pub fn observed_catalogue_claim_key(tenant: TenantId, mcp_server_id: &str, user: UserId) -> String {
    format!("ibgw:mcp:obs:t:{tenant}:s:{mcp_server_id}:p:{user}")
}

#[must_use]
pub fn observed_catalogue_global_key(minute: i64) -> String {
    format!("ibgw:mcp:obs:global:{minute}")
}

fn current_minute() -> Option<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_secs()).ok())
        .map(|seconds| seconds / 60)
}

async fn global_budget_granted(redis: &ConnectionManager, minute: i64) -> bool {
    let key = observed_catalogue_global_key(minute);
    let mut conn = redis.clone();
    match redis::pipe()
        .atomic()
        .cmd("INCR")
        .arg(&key)
        .cmd("EXPIRE")
        .arg(&key)
        .arg(GLOBAL_KEY_TTL_SECS)
        .query_async::<(i64, i64)>(&mut conn)
        .await
    {
        Ok((count, _)) => count <= i64::from(MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE),
        Err(error) => {
            warn!(error = %error, "mcp observed catalogue budget check failed; not submitting");
            false
        }
    }
}

pub async fn claim_observed_catalogue_window(
    redis: &ConnectionManager,
    tenant: TenantId,
    mcp_server_id: &str,
    user: UserId,
) -> ObservedCatalogueClaim {
    let Some(minute) = current_minute() else {
        return ObservedCatalogueClaim::Unavailable;
    };
    claim_observed_catalogue_window_in_minute(redis, tenant, mcp_server_id, user, minute).await
}

pub(crate) async fn claim_observed_catalogue_window_in_minute(
    redis: &ConnectionManager,
    tenant: TenantId,
    mcp_server_id: &str,
    user: UserId,
    minute: i64,
) -> ObservedCatalogueClaim {
    let key = observed_catalogue_claim_key(tenant, mcp_server_id, user);
    let mut conn = redis.clone();
    let claimed: Result<Option<String>, redis::RedisError> = redis::cmd("SET")
        .arg(&key)
        .arg(1)
        .arg("NX")
        .arg("EX")
        .arg(MCP_OBSERVED_CATALOGUE_WINDOW_SECS)
        .query_async(&mut conn)
        .await;

    match claimed {
        Ok(Some(_)) => {
            if global_budget_granted(redis, minute).await {
                ObservedCatalogueClaim::Granted
            } else {
                release_observed_catalogue_window(redis, tenant, mcp_server_id, user).await;
                ObservedCatalogueClaim::GlobalBudgetSpent
            }
        }
        Ok(None) => ObservedCatalogueClaim::AlreadySubmitted,
        Err(error) => {
            warn!(error = %error, "mcp observed catalogue window claim failed; not submitting");
            ObservedCatalogueClaim::Unavailable
        }
    }
}

pub async fn release_observed_catalogue_window(
    redis: &ConnectionManager,
    tenant: TenantId,
    mcp_server_id: &str,
    user: UserId,
) {
    let key = observed_catalogue_claim_key(tenant, mcp_server_id, user);
    let mut conn = redis.clone();
    if let Err(error) = redis::cmd("DEL")
        .arg(&key)
        .query_async::<i64>(&mut conn)
        .await
    {
        warn!(error = %error, "mcp observed catalogue window release failed");
    }
}

pub(crate) fn submission_for(
    user: UserId,
    catalogue: &McpObservedCatalogue,
) -> ObservedMcpCatalogueSubmission {
    ObservedMcpCatalogueSubmission {
        observed_by_user_id: user.as_uuid(),
        protocol_version: Some(catalogue.protocol_version.clone())
            .filter(|value| !value.trim().is_empty()),
        server_info: catalogue.server_info.clone(),
        instructions: catalogue.instructions.clone(),
        capabilities: catalogue.capabilities.clone(),
        tools: catalogue.tools.clone(),
    }
}

pub async fn submit_observed_catalogues(
    admin: Arc<dyn AdminClient>,
    redis: ConnectionManager,
    tenant: TenantId,
    user: UserId,
    catalogues: Vec<McpObservedCatalogue>,
) {
    for catalogue in catalogues {
        if uuid::Uuid::parse_str(&catalogue.mcp_server_id).is_err() {
            warn!(
                server = %catalogue.server_name,
                "mcp observed catalogue skipped: the console server identifier is not a uuid"
            );
            continue;
        }
        let claim =
            claim_observed_catalogue_window(&redis, tenant, &catalogue.mcp_server_id, user).await;
        if claim != ObservedCatalogueClaim::Granted {
            debug!(
                server = %catalogue.server_name,
                outcome = ?claim,
                "mcp observed catalogue submission skipped"
            );
            continue;
        }

        let submission = submission_for(user, &catalogue);
        if let Err(error) = admin
            .submit_observed_mcp_catalogue(tenant, &catalogue.mcp_server_id, &submission)
            .await
        {
            warn!(
                server = %catalogue.server_name,
                error = %error,
                "mcp observed catalogue submission failed"
            );
            release_observed_catalogue_window(&redis, tenant, &catalogue.mcp_server_id, user).await;
        }
    }
}

pub fn spawn_observed_catalogue_submission(
    admin: &Arc<dyn AdminClient>,
    redis: &ConnectionManager,
    tenant: TenantId,
    user: UserId,
    catalogues: &[McpObservedCatalogue],
) {
    if catalogues.is_empty() {
        return;
    }
    let admin = Arc::clone(admin);
    let redis = redis.clone();
    let owned = catalogues.to_vec();
    crate::lifecycle::spawn_tracked(async move {
        submit_observed_catalogues(admin, redis, tenant, user, owned).await;
    });
}

#[cfg(test)]
#[path = "mcp_observed_catalogue_tests.rs"]
mod tests;
