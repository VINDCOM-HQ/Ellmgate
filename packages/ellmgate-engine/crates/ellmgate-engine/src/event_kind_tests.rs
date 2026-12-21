use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use super::*;

fn names(kinds: impl Iterator<Item = EventKind>) -> BTreeSet<&'static str> {
    kinds.map(EventKind::name).collect()
}

fn source_files(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            source_files(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found.push(path);
        }
    }
}

fn engine_sources() -> Vec<(PathBuf, String)> {
    let mut files = Vec::new();
    source_files(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    files
        .into_iter()
        .filter_map(|path| std::fs::read_to_string(&path).ok().map(|text| (path, text)))
        .collect()
}

#[test]
fn every_kind_has_a_unique_dotted_name_that_round_trips() {
    let all = names(EventKind::ALL.iter().copied());
    assert_eq!(all.len(), EventKind::ALL.len());
    for kind in EventKind::ALL {
        let name = kind.name();
        assert!(
            name.split('.').count() >= 2
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'.' || byte == b'_'),
            "{name}"
        );
        assert_eq!(EventKind::from_name(name), Some(*kind));
    }
    assert_eq!(EventKind::from_name("not.a.registered.event"), None);
}

#[test]
fn the_broadcast_kinds_are_exactly_the_account_wide_events() {
    let broadcast = names(
        EventKind::ALL
            .iter()
            .copied()
            .filter(|kind| kind.scope() == Scope::Broadcast),
    );
    assert_eq!(
        broadcast,
        BTreeSet::from([
            "usage.status.changed",
            "provisioning.changed",
            "sign_in.expired",
        ])
    );
}

#[test]
fn the_audit_and_harness_audit_events_are_internal_and_nothing_else_is() {
    let internal = names(
        EventKind::ALL
            .iter()
            .copied()
            .filter(|kind| kind.visibility() == Visibility::Internal),
    );
    assert_eq!(
        internal,
        BTreeSet::from([
            "enterprise.permission.allowed",
            "enterprise.permission.denied",
            "enterprise.permission.approved",
            "enterprise.permission.rejected",
            "enterprise.permission.auto_approve_blocked",
            "enterprise.shell.executed",
            "enterprise.tool_call.executed",
            "agent.permission.denied",
            "policy.repeated_block",
            "execution.elevated_refused",
            "execution.elevated_session",
            "harness.audit",
        ])
    );
}

#[test]
fn every_event_the_audit_uploader_maps_is_registered_as_internal() {
    let source = include_str!("audit.rs");
    let mapped: Vec<&str> = source
        .lines()
        .filter_map(|line| line.trim().strip_prefix('"'))
        .filter_map(|rest| rest.split_once("\" =>").map(|(name, _)| name))
        .collect();
    assert!(!mapped.is_empty());
    for name in mapped {
        let kind = EventKind::from_name(name);
        assert!(kind.is_some(), "{name} is not registered");
        assert_eq!(
            kind.map(EventKind::visibility),
            Some(Visibility::Internal),
            "{name}"
        );
    }
}

#[test]
fn every_publish_site_names_a_registered_kind() {
    let mut offenders = Vec::new();
    for (path, text) in engine_sources()
        .into_iter()
        .filter(|(path, _)| !path.ends_with("event_kind_tests.rs"))
    {
        let compact: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        for (index, _) in compact.match_indices("event_hub::publish(") {
            let call = &compact[index..];
            let Some(second) = call.split(',').nth(1) else {
                continue;
            };
            let second = second.trim();
            if !second.starts_with("crate::event_kind::EventKind::")
                && !second.starts_with("EventKind::")
                && second != "kind"
            {
                offenders.push(format!("{}: {second}", path.display()));
            }
        }
    }
    assert!(offenders.is_empty(), "{offenders:#?}");
}

#[test]
fn the_public_names_are_taken_from_the_engine_event_registry() {
    let public: BTreeSet<&str> = EventKind::public_names().into_iter().collect();
    let declared: BTreeSet<&str> = ellmgate_engine_api::EngineEvent::NAMES
        .iter()
        .copied()
        .collect();
    assert_eq!(public, declared);
}

#[tokio::test]
async fn an_internal_event_reaches_the_bus_but_never_carries_a_stream_frame() {
    let mut events = crate::event_hub::subscribe();
    crate::event_hub::publish(
        "/internal-only",
        EventKind::EnterprisePermissionDenied,
        serde_json::json!({ "sessionId": "sn_1", "toolName": "bash" }),
    );
    let notice = std::iter::from_fn(|| events.try_recv().ok())
        .find(|notice| notice.directory == "/internal-only")
        .expect("the audit feed still sees the event");
    assert_eq!(notice.kind, Some(EventKind::EnterprisePermissionDenied));
    assert!(notice.frame.is_none());
}
