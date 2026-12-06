use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use redis::aio::ConnectionManager;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::web::searxng::enabled_engines;
use crate::web::searxng_wire::SearxngConfig;

pub const UNRESPONSIVE_WINDOW_SECS: i64 = 30 * 60;
pub const HEALTH_CATEGORIES: [&str; 4] = ["general", "news", "it", "science"];
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_CONFIG_BYTES: usize = 4 * 1024 * 1024;
const MAX_ENGINES_RECORDED: usize = 64;
const MAX_ENGINE_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthStatus {
    Ok,
    Degraded,
    Down,
    NotConfigured,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthReason {
    NotConfigured,
    Unreachable,
    ClientUnavailable,
    NoGeneralEngines,
    GeneralEnginesUnresponsive,
    SomeEnginesFailing,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryHealth {
    pub enabled: Vec<String>,
    pub recently_unresponsive: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexHealth {
    pub status: HealthStatus,
    pub checked_at: String,
    pub categories: BTreeMap<String, CategoryHealth>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<HealthReason>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeOutcome {
    NotConfigured,
    Unreachable,
    ClientUnavailable,
    Reachable(SearxngConfig),
}

fn sorted(set: HashSet<String>) -> Vec<String> {
    let mut entries: Vec<String> = set.into_iter().collect();
    entries.sort();
    entries
}

pub fn category_health(
    probe: &ProbeOutcome,
    unresponsive: &BTreeMap<String, Vec<String>>,
) -> BTreeMap<String, CategoryHealth> {
    HEALTH_CATEGORIES
        .iter()
        .map(|category| {
            let enabled = match probe {
                ProbeOutcome::Reachable(config) => sorted(enabled_engines(config, category)),
                ProbeOutcome::NotConfigured
                | ProbeOutcome::Unreachable
                | ProbeOutcome::ClientUnavailable => Vec::new(),
            };
            let recently_unresponsive = unresponsive.get(*category).cloned().unwrap_or_default();
            (
                (*category).to_string(),
                CategoryHealth {
                    enabled,
                    recently_unresponsive,
                },
            )
        })
        .collect()
}

pub fn derive_status(
    probe: &ProbeOutcome,
    categories: &BTreeMap<String, CategoryHealth>,
) -> (HealthStatus, Option<HealthReason>) {
    match probe {
        ProbeOutcome::NotConfigured => {
            return (
                HealthStatus::NotConfigured,
                Some(HealthReason::NotConfigured),
            );
        }
        ProbeOutcome::Unreachable => return (HealthStatus::Down, Some(HealthReason::Unreachable)),
        ProbeOutcome::ClientUnavailable => {
            return (HealthStatus::Down, Some(HealthReason::ClientUnavailable));
        }
        ProbeOutcome::Reachable(_) => {}
    }
    let general = categories.get("general").cloned().unwrap_or_default();
    if general.enabled.is_empty() {
        return (HealthStatus::Down, Some(HealthReason::NoGeneralEngines));
    }
    if general
        .enabled
        .iter()
        .all(|engine| general.recently_unresponsive.contains(engine))
    {
        return (
            HealthStatus::Down,
            Some(HealthReason::GeneralEnginesUnresponsive),
        );
    }
    let failing: usize = categories
        .values()
        .map(|category| {
            category
                .recently_unresponsive
                .iter()
                .filter(|engine| category.enabled.contains(engine))
                .count()
        })
        .sum();
    if failing > 0 {
        return (
            HealthStatus::Degraded,
            Some(HealthReason::SomeEnginesFailing),
        );
    }
    (HealthStatus::Ok, None)
}

pub fn backend_key(backend: &str) -> String {
    let normalised = backend.trim().trim_end_matches('/').to_ascii_lowercase();
    let digest = Sha256::digest(normalised.as_bytes());
    hex::encode(&digest[..12])
}

pub fn unresponsive_key(backend: &str, category: &str) -> String {
    format!(
        "ibgw:web:health:unresponsive:{}:{category}",
        backend_key(backend)
    )
}

fn engine_names(engines: &[String]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for engine in engines {
        let trimmed = engine.trim();
        if trimmed.is_empty() || trimmed.chars().count() > MAX_ENGINE_NAME_CHARS {
            continue;
        }
        if !names.iter().any(|name| name == trimmed) {
            names.push(trimmed.to_string());
        }
        if names.len() >= MAX_ENGINES_RECORDED {
            break;
        }
    }
    names
}

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

pub async fn record_unresponsive(
    redis: &ConnectionManager,
    backend: &str,
    category: &str,
    engines: &[String],
) {
    let names = engine_names(engines);
    if names.is_empty() {
        return;
    }
    let key = unresponsive_key(backend, category);
    let now = now_secs();
    let mut pipeline = redis::pipe();
    for name in &names {
        pipeline.cmd("ZADD").arg(&key).arg(now).arg(name).ignore();
    }
    pipeline
        .cmd("ZREMRANGEBYSCORE")
        .arg(&key)
        .arg("-inf")
        .arg(now - UNRESPONSIVE_WINDOW_SECS)
        .ignore()
        .cmd("EXPIRE")
        .arg(&key)
        .arg(UNRESPONSIVE_WINDOW_SECS)
        .ignore();
    let mut connection = redis.clone();
    if let Err(error) = pipeline.query_async::<()>(&mut connection).await {
        tracing::debug!(error = %error, "unresponsive search engines could not be recorded");
    }
}

pub async fn recently_unresponsive(
    redis: &ConnectionManager,
    backend: &str,
    category: &str,
) -> Vec<String> {
    let key = unresponsive_key(backend, category);
    let since = now_secs() - UNRESPONSIVE_WINDOW_SECS;
    let mut connection = redis.clone();
    let result: redis::RedisResult<Vec<String>> = redis::cmd("ZRANGEBYSCORE")
        .arg(&key)
        .arg(since)
        .arg("+inf")
        .query_async(&mut connection)
        .await;
    match result {
        Ok(mut engines) => {
            engines.sort();
            engines
        }
        Err(error) => {
            tracing::debug!(error = %error, "unresponsive search engines could not be read");
            Vec::new()
        }
    }
}

pub async fn probe_index(client: &reqwest::Client, backend: &str) -> ProbeOutcome {
    let Ok(url) = reqwest::Url::parse(&format!("{}/config", backend.trim().trim_end_matches('/')))
    else {
        return ProbeOutcome::Unreachable;
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return ProbeOutcome::Unreachable;
    }
    let Ok(response) = client
        .get(url)
        .timeout(PROBE_TIMEOUT)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    else {
        return ProbeOutcome::Unreachable;
    };
    if !response.status().is_success() {
        return ProbeOutcome::Unreachable;
    }
    let Ok(body) = crate::web::fetch::read_capped(response, MAX_CONFIG_BYTES).await else {
        return ProbeOutcome::Unreachable;
    };
    match serde_json::from_slice::<SearxngConfig>(&body.bytes) {
        Ok(config) => ProbeOutcome::Reachable(config),
        Err(_) => ProbeOutcome::Unreachable,
    }
}

pub fn report(
    probe: &ProbeOutcome,
    unresponsive: &BTreeMap<String, Vec<String>>,
) -> SearchIndexHealth {
    let categories = category_health(probe, unresponsive);
    let (status, reason) = derive_status(probe, &categories);
    SearchIndexHealth {
        status,
        checked_at: crate::web::governance::occurred_now(),
        categories,
        reason,
    }
}

pub async fn check(
    service: &crate::web::WebService,
    admin: &dyn crate::admin::AdminClient,
    redis: &ConnectionManager,
    tenant: crate::ids::TenantId,
) -> Result<SearchIndexHealth, crate::web::WebError> {
    service.policy_for(admin, tenant).await?;
    let Ok(backend) = service.backend_url() else {
        return Ok(report(&ProbeOutcome::NotConfigured, &BTreeMap::new()));
    };
    let probe = match service.search_index() {
        Ok(index) => probe_index(&index.client, &index.base).await,
        Err(refusal) => {
            tracing::warn!(error = %refusal.message(), "the search index client is unavailable");
            ProbeOutcome::ClientUnavailable
        }
    };
    let mut unresponsive = BTreeMap::new();
    for category in HEALTH_CATEGORIES {
        let engines = recently_unresponsive(redis, &backend, category).await;
        unresponsive.insert(category.to_string(), engines);
    }
    Ok(report(&probe, &unresponsive))
}

#[cfg(test)]
#[path = "health_tests.rs"]
mod tests;
