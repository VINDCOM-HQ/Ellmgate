use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_ALLOW_HOSTS: usize = 100;
pub const MAX_ALLOW_PATHS: usize = 100;
const MAX_HOST_LEN: usize = 253;
const MAX_PATH_LEN: usize = 4096;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct SandboxSpec {
    pub mode: String,
    #[serde(rename = "allowNetwork")]
    pub allow_network: bool,
    #[serde(rename = "allowHosts", default)]
    pub allow_hosts: Vec<String>,
    #[serde(rename = "allowPaths", default)]
    pub allow_paths: Vec<String>,
}

impl SandboxSpec {
    pub fn default_off() -> Self {
        Self {
            mode: "off".to_string(),
            allow_network: true,
            allow_hosts: Vec::new(),
            allow_paths: Vec::new(),
        }
    }

    pub fn is_off(&self) -> bool {
        self.mode == "off"
    }

    pub fn wants_network(&self) -> bool {
        self.allow_network || !self.allow_hosts.is_empty()
    }

    pub fn denies_direct_network(&self) -> bool {
        !self.wants_network() || !self.allow_hosts.is_empty()
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SandboxEntry {
    pub scope: String,
    #[serde(rename = "scopeId")]
    pub scope_id: String,
    pub spec: SandboxSpec,
}

#[derive(Debug, Clone)]
pub struct SandboxResolution {
    pub spec: SandboxSpec,
    pub enforced: bool,
}

fn validate_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "off" => Ok("off"),
        "workspace" => Ok("workspace"),
        "strict" => Ok("strict"),
        _ => Err("invalid sandbox mode".to_string()),
    }
}

fn reject_dangerous_chars(value: &str) -> Result<(), String> {
    if value.as_bytes().contains(&0) {
        return Err("value contains NUL byte".to_string());
    }
    if value.contains('\r') || value.contains('\n') {
        return Err("value contains CR/LF".to_string());
    }
    Ok(())
}

fn validate_host(host: &str) -> Result<String, String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err("host is empty".to_string());
    }
    if trimmed.len() > MAX_HOST_LEN {
        return Err("host exceeds maximum length".to_string());
    }
    reject_dangerous_chars(trimmed)?;
    let ok = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']' | b'_'));
    if !ok {
        return Err("host contains disallowed characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("path is empty".to_string());
    }
    if trimmed.len() > MAX_PATH_LEN {
        return Err("path exceeds maximum length".to_string());
    }
    reject_dangerous_chars(trimmed)?;
    let is_unix_abs = trimmed.starts_with('/');
    let is_win_drive = trimmed.as_bytes().get(1).is_some_and(|&b| b == b':')
        && trimmed
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
        && trimmed
            .as_bytes()
            .get(2)
            .is_some_and(|&b| b == b'\\' || b == b'/');
    let is_win_unc = trimmed.starts_with("\\\\") || trimmed.starts_with("//");
    if !(is_unix_abs || is_win_drive || is_win_unc) {
        return Err("path must be absolute".to_string());
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err("path contains traversal segment".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_spec(spec: &SandboxSpec) -> Result<SandboxSpec, String> {
    let mode = validate_mode(&spec.mode)?.to_string();

    if spec.allow_hosts.len() > MAX_ALLOW_HOSTS {
        return Err("too many allow-hosts entries".to_string());
    }
    if spec.allow_paths.len() > MAX_ALLOW_PATHS {
        return Err("too many allow-paths entries".to_string());
    }

    let mut hosts = Vec::with_capacity(spec.allow_hosts.len());
    let mut hosts_seen: BTreeSet<String> = BTreeSet::new();
    for raw in &spec.allow_hosts {
        let v = validate_host(raw)?;
        if hosts_seen.insert(v.clone()) {
            hosts.push(v);
        }
    }

    let mut paths = Vec::with_capacity(spec.allow_paths.len());
    let mut paths_seen: BTreeSet<String> = BTreeSet::new();
    for raw in &spec.allow_paths {
        let v = validate_path(raw)?;
        if paths_seen.insert(v.clone()) {
            paths.push(v);
        }
    }

    Ok(SandboxSpec {
        mode,
        allow_network: spec.allow_network,
        allow_hosts: hosts,
        allow_paths: paths,
    })
}

fn mode_strictness(mode: &str) -> u8 {
    match mode {
        "strict" => 2,
        "workspace" => 1,
        _ => 0,
    }
}

fn scope_precedence(scope: &str) -> u8 {
    match scope {
        "hostname" => 4,
        "group" => 3,
        "user" => 2,
        _ => 1,
    }
}

fn merge_spec(a: &SandboxSpec, b: &SandboxSpec) -> SandboxSpec {
    let mode = if mode_strictness(&a.mode) >= mode_strictness(&b.mode) {
        a.mode.clone()
    } else {
        b.mode.clone()
    };
    let allow_network = a.allow_network && b.allow_network;
    let a_hosts: BTreeSet<&String> = a.allow_hosts.iter().collect();
    let b_hosts: BTreeSet<&String> = b.allow_hosts.iter().collect();
    let a_paths: BTreeSet<&String> = a.allow_paths.iter().collect();
    let b_paths: BTreeSet<&String> = b.allow_paths.iter().collect();

    let mut allow_hosts: Vec<String> = a_hosts
        .intersection(&b_hosts)
        .map(|s| (*s).clone())
        .collect();
    allow_hosts.sort();
    let mut allow_paths: Vec<String> = a_paths
        .intersection(&b_paths)
        .map(|s| (*s).clone())
        .collect();
    allow_paths.sort();

    SandboxSpec {
        mode,
        allow_network,
        allow_hosts,
        allow_paths,
    }
}

pub fn resolve_from_matches(
    entries: &[SandboxEntry],
    local_preference: Option<&SandboxSpec>,
) -> SandboxResolution {
    let mut applied: Vec<SandboxEntry> = entries
        .iter()
        .filter(|e| validate_spec(&e.spec).is_ok())
        .cloned()
        .collect();

    applied.sort_by(|a, b| {
        let prec = scope_precedence(&b.scope).cmp(&scope_precedence(&a.scope));
        if prec != std::cmp::Ordering::Equal {
            return prec;
        }
        mode_strictness(&b.spec.mode).cmp(&mode_strictness(&a.spec.mode))
    });

    if applied.is_empty() {
        let fallback = local_preference
            .cloned()
            .unwrap_or_else(SandboxSpec::default_off);
        return SandboxResolution {
            spec: fallback,
            enforced: false,
        };
    }

    let first_spec = applied[0].spec.clone();
    let merged = applied
        .iter()
        .skip(1)
        .fold(first_spec, |acc, e| merge_spec(&acc, &e.spec));

    let final_spec = if let Some(pref) = local_preference {
        if mode_strictness(&pref.mode) > mode_strictness(&merged.mode) {
            merge_spec(&merged, pref)
        } else {
            merged
        }
    } else {
        merged
    };

    SandboxResolution {
        spec: final_spec,
        enforced: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(mode: &str, network: bool, hosts: &[&str], paths: &[&str]) -> SandboxSpec {
        SandboxSpec {
            mode: mode.to_string(),
            allow_network: network,
            allow_hosts: hosts.iter().map(|s| s.to_string()).collect(),
            allow_paths: paths.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn entry(scope: &str, s: SandboxSpec) -> SandboxEntry {
        SandboxEntry {
            scope: scope.to_string(),
            scope_id: "id".to_string(),
            spec: s,
        }
    }

    #[test]
    fn the_sandbox_spec_reads_camel_case_only() {
        let camel = serde_json::json!({ "mode": "off", "allowNetwork": true });
        assert!(serde_json::from_value::<SandboxSpec>(camel).is_ok());
        let snake = serde_json::json!({ "mode": "off", "allow_network": true });
        assert!(serde_json::from_value::<SandboxSpec>(snake).is_err());
    }

    #[test]
    fn empty_resolves_to_off_unenforced() {
        let r = resolve_from_matches(&[], None);
        assert_eq!(r.spec.mode, "off");
        assert!(!r.enforced);
    }

    #[test]
    fn single_strict_entry_is_enforced() {
        let r = resolve_from_matches(&[entry("user", spec("strict", false, &[], &[]))], None);
        assert_eq!(r.spec.mode, "strict");
        assert!(r.enforced);
    }

    #[test]
    fn most_restrictive_mode_wins() {
        let entries = vec![
            entry("hostname", spec("workspace", true, &[], &[])),
            entry("user", spec("strict", false, &[], &[])),
        ];
        assert_eq!(resolve_from_matches(&entries, None).spec.mode, "strict");
    }

    #[test]
    fn network_deny_wins_and_allowlists_intersect() {
        let entries = vec![
            entry(
                "user",
                spec("strict", true, &["a.example", "b.example"], &["/a", "/b"]),
            ),
            entry(
                "group",
                spec("strict", false, &["b.example", "c.example"], &["/b", "/c"]),
            ),
        ];
        let r = resolve_from_matches(&entries, None);
        assert!(!r.spec.allow_network);
        assert_eq!(r.spec.allow_hosts, vec!["b.example".to_string()]);
        assert_eq!(r.spec.allow_paths, vec!["/b".to_string()]);
    }

    #[test]
    fn local_preference_can_tighten_but_not_loosen() {
        let admin = vec![entry("user", spec("workspace", true, &[], &[]))];
        let tighten = spec("strict", false, &[], &[]);
        assert_eq!(
            resolve_from_matches(&admin, Some(&tighten)).spec.mode,
            "strict"
        );
        let loosen = spec("off", true, &[], &[]);
        assert_eq!(
            resolve_from_matches(&admin, Some(&loosen)).spec.mode,
            "workspace"
        );
    }

    #[test]
    fn malformed_entry_is_discarded() {
        let entries = vec![
            entry("user", spec("bogus-mode", true, &[], &[])),
            entry("group", spec("strict", false, &[], &[])),
        ];
        let r = resolve_from_matches(&entries, None);
        assert_eq!(r.spec.mode, "strict");
    }

    #[test]
    fn validate_spec_rejects_relative_path_and_caps_lists() {
        assert!(validate_spec(&spec("strict", false, &[], &["relative/path"])).is_err());
        let many: Vec<String> = (0..MAX_ALLOW_PATHS + 1).map(|i| format!("/p{i}")).collect();
        let over = SandboxSpec {
            mode: "strict".to_string(),
            allow_network: false,
            allow_hosts: vec![],
            allow_paths: many,
        };
        assert!(validate_spec(&over).is_err());
    }
}
