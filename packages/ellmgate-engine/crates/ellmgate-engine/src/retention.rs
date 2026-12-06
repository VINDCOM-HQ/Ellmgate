use std::collections::HashSet;

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use crate::AppState;
use crate::store::StoredSession;

fn parse_days(value: Option<&str>) -> Result<Option<u64>> {
    let Some(value) = value else {
        return Ok(None);
    };
    let days: u64 = value
        .parse()
        .context("ELLMGATE_LOCAL_SESSION_RETENTION_DAYS must be a positive integer")?;
    ensure!(
        (1..=36500).contains(&days),
        "Local session retention must be between 1 and 36500 days"
    );
    Ok(Some(days))
}

fn session_id(record: &Value) -> Option<&str> {
    record.get("id").and_then(Value::as_str)
}

pub(crate) struct RetentionScan<'a> {
    pub records: &'a [StoredSession],
    pub live: &'a HashSet<String>,
    pub cutoff: u64,
}

fn expired_tree(index: usize, scan: &RetentionScan<'_>, visiting: &mut HashSet<usize>) -> bool {
    if !visiting.insert(index) {
        return false;
    }
    let stored = &scan.records[index];
    let Some(id) = session_id(&stored.record) else {
        return false;
    };
    if scan.live.contains(id) {
        return false;
    }
    let modified = stored
        .record
        .get("time")
        .and_then(|time| time.get("updated").or_else(|| time.get("created")))
        .and_then(Value::as_u64);
    if modified.is_none_or(|time| time >= scan.cutoff) {
        return false;
    }
    for (child_index, child) in scan.records.iter().enumerate() {
        if child.workspace == stored.workspace
            && child.record.get("parentId").and_then(Value::as_str) == Some(id)
            && !expired_tree(child_index, scan, visiting)
        {
            return false;
        }
    }
    visiting.remove(&index);
    true
}

pub(crate) fn expired(scan: &RetentionScan<'_>) -> Vec<usize> {
    (0..scan.records.len())
        .filter(|index| expired_tree(*index, scan, &mut HashSet::new()))
        .collect()
}

fn resolve_days(managed: Option<u64>, environment: Option<&str>) -> Result<Option<u64>> {
    if let Some(days) = managed.filter(|days| (1..=36500).contains(days)) {
        return Ok(Some(days));
    }
    parse_days(environment)
}

pub(crate) fn apply_with_days(state: &AppState, days: u64) -> Result<usize> {
    let repository = state.storage.repository()?;
    let cutoff = crate::clock::now_ms().saturating_sub(days.saturating_mul(86_400_000));
    let records = repository.all_sessions()?;
    let live: HashSet<String> = repository.live_turn_leases()?.into_iter().collect();
    let scan = RetentionScan {
        records: &records,
        live: &live,
        cutoff,
    };
    let doomed = expired(&scan);
    for index in &doomed {
        let stored = &records[*index];
        let Some(id) = session_id(&stored.record) else {
            continue;
        };
        if repository.turn_lease_is_live(id)? {
            continue;
        }
        let directory = stored
            .record
            .get("directory")
            .and_then(Value::as_str)
            .unwrap_or_default();
        crate::session::remove_session(state, directory, &stored.workspace, id);
        state.storage.ensure_access()?;
    }
    Ok(doomed.len())
}

pub(crate) fn apply_before_access(state: &AppState) -> Result<()> {
    let configured = crate::config::development_env("ELLMGATE_LOCAL_SESSION_RETENTION_DAYS");
    let Some(days) = resolve_days(
        crate::config_get::managed_local_session_retention_days(),
        configured.as_deref(),
    )?
    else {
        return Ok(());
    };
    state.storage.ensure_access()?;
    ensure!(
        !crate::session::has_active_session(),
        "Cannot apply retention while sessions are active"
    );
    apply_with_days(state, days).map(drop)
}

#[cfg(test)]
#[path = "retention_tests.rs"]
mod tests;
