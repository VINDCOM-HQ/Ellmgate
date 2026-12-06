use std::collections::BTreeSet;

use anyhow::{bail, Result};

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 3;

const APPCONTAINER_SID_PREFIX: &str = "S-1-15-2-";

#[derive(Debug, PartialEq, Eq)]
pub struct GcPlan<T> {
    pub keep: Vec<T>,
    pub removed: usize,
}

impl<T> GcPlan<T> {
    pub fn needs_rewrite(&self) -> bool {
        self.removed > 0
    }
}

pub fn ensure_no_spawns_in_flight(spawns_in_flight: bool) -> Result<()> {
    if spawns_in_flight {
        bail!("refusing to GC loopback exemptions while AppContainer spawns are in flight");
    }
    Ok(())
}

pub fn is_appcontainer_sid(candidate: &str) -> bool {
    candidate
        .strip_prefix(APPCONTAINER_SID_PREFIX)
        .is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .split('-')
                    .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        })
}

pub fn parse_owned(text: &str) -> BTreeSet<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| is_appcontainer_sid(line))
        .map(str::to_string)
        .collect()
}

pub fn render_owned(owned: &BTreeSet<String>) -> String {
    owned
        .iter()
        .map(|sid| format!("{sid}\n"))
        .collect::<String>()
}

pub fn plan_owned_gc<T>(
    entries: Vec<T>,
    owned: &BTreeSet<String>,
    sid_string: impl Fn(&T) -> Option<String>,
    is_live: impl Fn(&str) -> bool,
) -> GcPlan<T> {
    let total = entries.len();
    let keep: Vec<T> = entries
        .into_iter()
        .filter(|entry| match sid_string(entry) {
            Some(sid) => !owned.contains(&sid) || is_live(&sid),
            None => true,
        })
        .collect();
    let removed = total - keep.len();
    GcPlan { keep, removed }
}

pub fn remaining_owned(
    owned: &BTreeSet<String>,
    is_live: impl Fn(&str) -> bool,
) -> BTreeSet<String> {
    owned.iter().filter(|sid| is_live(sid)).cloned().collect()
}

pub fn merged_for_add<T: PartialEq>(current: Result<Vec<T>>, ours: T) -> Result<Option<Vec<T>>> {
    let current = current?;
    if current.contains(&ours) {
        return Ok(None);
    }
    let mut merged = current;
    merged.push(ours);
    Ok(Some(merged))
}

#[derive(Debug, PartialEq, Eq)]
pub struct GcReport {
    pub exit_code: i32,
    pub line: String,
    pub is_error: bool,
}

pub fn gc_report(outcome: &Result<usize>) -> GcReport {
    match outcome {
        Ok(0) => GcReport {
            exit_code: EXIT_OK,
            line: String::from("ellmgate-sandbox: no orphaned Ellmgate loopback exemptions"),
            is_error: false,
        },
        Ok(1) => GcReport {
            exit_code: EXIT_OK,
            line: String::from("ellmgate-sandbox: removed 1 orphaned Ellmgate loopback exemption"),
            is_error: false,
        },
        Ok(removed) => GcReport {
            exit_code: EXIT_OK,
            line: format!(
                "ellmgate-sandbox: removed {removed} orphaned Ellmgate loopback exemptions"
            ),
            is_error: false,
        },
        Err(error) => GcReport {
            exit_code: EXIT_FAILED,
            line: format!("ellmgate-sandbox: gc-loopback failed: {error:#}"),
            is_error: true,
        },
    }
}

#[cfg(test)]
#[path = "loopback_gc_tests.rs"]
mod tests;
