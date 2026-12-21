use ellmgate_safe_remove::ScratchDir;

use super::*;
use crate::lessons::record::{Evidence, LIFETIME_MS, LessonStatus, Provenance};
use crate::storage::StorageBinding;

fn scratch(name: &str) -> ScratchDir {
    ScratchDir::new(&format!("ellmgate-lessons-{name}")).unwrap_or_else(|error| panic!("{error}"))
}

pub(super) fn lesson(id: &str, persona: &str, created_at: u64) -> Lesson {
    Lesson {
        id: id.to_string(),
        workspace: String::from("ws_main"),
        persona: persona.to_string(),
        kind: crate::lessons::kinds::LessonKind::RunTargetedTestsBeforeFull,
        subject: Some(String::from("src/payments.rs")),
        status: LessonStatus::Kept,
        evidence: Evidence {
            loop_id: String::from("lp_1"),
            session_id: String::from("sn_1"),
            candidate: 1,
        },
        provenance: Provenance {
            persona: persona.to_string(),
            harness_version: 3,
            model: String::from("model-a"),
            provider: String::from("provider-a"),
            date: created_at,
        },
        created_at,
        updated_at: created_at,
        expires_at: created_at + LIFETIME_MS,
        kept_at: Some(created_at),
        wins: 0,
        losses: 0,
        retired: false,
    }
}

fn ids(lessons: &[Lesson]) -> Vec<String> {
    let mut found: Vec<String> = lessons.iter().map(|lesson| lesson.id.clone()).collect();
    found.sort();
    found
}

fn identity(subject: &str) -> StorageBinding {
    StorageBinding {
        tenant_id: String::from("11111111-1111-4111-8111-111111111111"),
        issuer: String::from("https://console.example.com"),
        subject: subject.to_string(),
    }
}

fn bound(root: &std::path::Path, subject: &str) -> Storage {
    let storage = Storage::enterprise_at(root.to_path_buf());
    storage
        .bind_identity(identity(subject))
        .unwrap_or_else(|error| panic!("{error}"));
    storage
}

#[test]
fn a_lesson_round_trips_with_its_provenance() {
    let dir = scratch("round-trip");
    let storage = Storage::at(dir.path().join("storage"));
    let kept = lesson("lsn_00000000000000a1", "build", crate::clock::now_ms());
    write(&storage, &kept).unwrap_or_else(|error| panic!("{error:?}"));
    let found = listed(&storage, "ws_main", Some("build"), crate::clock::now_ms());
    assert_eq!(found, vec![kept]);
    assert!(listed(&storage, "ws_main", Some("plan"), crate::clock::now_ms()).is_empty());
    assert!(listed(&storage, "ws_other", None, crate::clock::now_ms()).is_empty());
}

#[test]
fn expired_lessons_are_removed_when_read() {
    let dir = scratch("expiry");
    let storage = Storage::at(dir.path().join("storage"));
    write(&storage, &lesson("lsn_00000000000000a1", "build", 1_000)).unwrap_or_default();
    write(&storage, &lesson("lsn_00000000000000a2", "build", 5_000)).unwrap_or_default();
    let later = 1_000 + LIFETIME_MS + 1;
    assert_eq!(
        ids(&listed(&storage, "ws_main", None, later)),
        vec!["lsn_00000000000000a2"]
    );
    assert_eq!(
        ids(&listed(&storage, "ws_main", None, 1_000)),
        vec!["lsn_00000000000000a2"]
    );
}

#[test]
fn the_cap_evicts_retired_then_worst_then_oldest() {
    let older = lesson("lsn_00000000000000b1", "build", 1);
    let worse = Lesson {
        losses: 1,
        ..lesson("lsn_00000000000000b2", "build", 2)
    };
    let retired = Lesson {
        retired: true,
        wins: 5,
        ..lesson("lsn_00000000000000b3", "build", 3)
    };
    let kept = vec![older.clone(), worse.clone(), retired.clone()];
    assert_eq!(evictions(&kept, 3), vec![retired.id.clone()]);
    assert_eq!(
        evictions(&kept, 2),
        vec![retired.id.clone(), worse.id.clone()]
    );
    assert_eq!(evictions(&kept, 1), vec![retired.id, worse.id, older.id]);
    assert!(evictions(&kept, 10).is_empty());
}

#[test]
fn saving_past_the_cap_keeps_at_most_max_kept() {
    let dir = scratch("cap");
    let storage = Storage::at(dir.path().join("storage"));
    let now = crate::clock::now_ms();
    for (index, id) in [
        "lsn_00000000000000c1",
        "lsn_00000000000000c2",
        "lsn_00000000000000c3",
    ]
    .iter()
    .enumerate()
    {
        save(&storage, &lesson(id, "build", now + index as u64), 2)
            .unwrap_or_else(|error| panic!("{error:?}"));
    }
    assert_eq!(
        ids(&listed(&storage, "ws_main", Some("build"), now)),
        vec!["lsn_00000000000000c2", "lsn_00000000000000c3"]
    );
    assert_eq!(
        save(&storage, &lesson("lsn_00000000000000c4", "build", now), 0),
        Err(LessonRejection::Disabled)
    );
}

#[test]
fn purge_removes_by_persona_or_everything() {
    let dir = scratch("purge");
    let storage = Storage::at(dir.path().join("storage"));
    let now = crate::clock::now_ms();
    write(&storage, &lesson("lsn_00000000000000d1", "build", now)).unwrap_or_default();
    write(&storage, &lesson("lsn_00000000000000d2", "plan", now)).unwrap_or_default();
    assert_eq!(purge(&storage, None, Some("build")), 1);
    assert_eq!(
        ids(&listed(&storage, "ws_main", None, now)),
        vec!["lsn_00000000000000d2"]
    );
    assert_eq!(purge(&storage, None, None), 1);
    assert!(listed(&storage, "ws_main", None, now).is_empty());
}

#[test]
fn a_foreign_identity_cannot_read_another_persons_lessons() {
    let dir = scratch("foreign");
    let root = dir.path().join("storage");
    let now = crate::clock::now_ms();
    let alice = bound(&root, "alice");
    write(&alice, &lesson("lsn_00000000000000e1", "build", now))
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(listed(&alice, "ws_main", None, now).len(), 1);
    let bob = bound(&root, "bob");
    assert!(listed(&bob, "ws_main", None, now).is_empty());
    assert!(!remove(&bob, "ws_main", "lsn_00000000000000e1"));
    assert_eq!(purge(&bob, None, None), 0);
    assert_eq!(listed(&alice, "ws_main", None, now).len(), 1);
}

#[test]
fn the_lessons_go_with_the_identity_namespace() {
    let dir = scratch("wiped");
    let root = dir.path().join("storage");
    let now = crate::clock::now_ms();
    let alice = bound(&root, "alice");
    write(&alice, &lesson("lsn_00000000000000f1", "build", now))
        .unwrap_or_else(|error| panic!("{error:?}"));
    drop(alice);
    let identities = root.join(crate::storage::IDENTITIES_DIR);
    let namespaces: Vec<std::path::PathBuf> = std::fs::read_dir(&identities)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .collect()
        })
        .unwrap_or_default();
    assert_eq!(namespaces.len(), 1);
    std::fs::remove_dir_all(&namespaces[0]).unwrap_or_else(|error| panic!("{error}"));
    let again = bound(&root, "alice");
    assert!(listed(&again, "ws_main", None, now).is_empty());
}

#[test]
fn a_pending_lesson_is_kept_or_discarded_only_by_its_id_and_only_once() {
    let dir = scratch("confirm");
    let storage = Storage::at(dir.path().join("storage"));
    let now = crate::clock::now_ms();
    let pending = Lesson {
        status: LessonStatus::Pending,
        kept_at: None,
        ..lesson("lsn_00000000000000b1", "build", now)
    };
    let other = Lesson {
        status: LessonStatus::Pending,
        kept_at: None,
        ..lesson("lsn_00000000000000b2", "build", now)
    };
    write(&storage, &pending).unwrap_or_default();
    write(&storage, &other).unwrap_or_default();
    let kept = confirm(&storage, "ws_main", "lsn_00000000000000b1", now + 5)
        .unwrap_or_else(|| panic!("the pending lesson is kept"));
    assert_eq!(kept.status, LessonStatus::Kept);
    assert_eq!(kept.kept_at, Some(now + 5));
    assert!(confirm(&storage, "ws_main", "lsn_00000000000000b1", now + 6).is_none());
    assert!(confirm(&storage, "ws_other", "lsn_00000000000000b2", now).is_none());
    assert!(!discard(&storage, "ws_main", "lsn_00000000000000b1"));
    assert!(discard(&storage, "ws_main", "lsn_00000000000000b2"));
    assert!(!discard(&storage, "ws_main", "lsn_00000000000000b2"));
    assert_eq!(
        ids(&listed(&storage, "ws_main", None, now)),
        vec!["lsn_00000000000000b1"]
    );
}
