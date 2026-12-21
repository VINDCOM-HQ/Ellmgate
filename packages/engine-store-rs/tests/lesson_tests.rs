mod common;

use common::*;
use ellmgate_engine_store::{LessonScope, Store, StoreError, VersionedPut};

type Checked = Result<(), Box<dyn std::error::Error>>;

const BODY: &[u8] =
    b"{\"v\":1,\"cue\":\"flaky payment tests\",\"lesson\":\"run them one file at a time\"}";

fn put(updated_ms: i64) -> VersionedPut<'static> {
    VersionedPut {
        expected_rv: None,
        updated_ms,
        body: BODY,
    }
}

fn scope<'a>(workspace: &'a str, persona: &'a str) -> LessonScope<'a> {
    LessonScope { workspace, persona }
}

fn ids(store: &Store, workspace: &str, persona: Option<&str>) -> Result<Vec<String>, StoreError> {
    Ok(store
        .lessons(workspace, persona)?
        .into_iter()
        .map(|row| row.record.id)
        .collect())
}

#[test]
fn a_lesson_round_trips_inside_its_workspace_and_persona() -> Checked {
    let scratch = ScratchDir::new("lesson-round-trip");
    let mut store = open(&scratch.root());
    assert_eq!(
        store.put_lesson(scope("ws_a", "build"), "lsn_1", put(5))?,
        1
    );
    store.put_lesson(scope("ws_a", "review"), "lsn_2", put(9))?;
    store.put_lesson(scope("ws_b", "build"), "lsn_3", put(7))?;
    let found = store.lessons("ws_a", Some("build"))?;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].persona, "build");
    assert_eq!(found[0].record.body.as_slice(), BODY);
    assert_eq!(ids(&store, "ws_a", None)?, vec!["lsn_2", "lsn_1"]);
    assert_eq!(store.lesson_count("ws_a", "build")?, 1);
    Ok(())
}

#[test]
fn a_lesson_is_replaced_only_at_its_current_revision() -> Checked {
    let scratch = ScratchDir::new("lesson-revision");
    let mut store = open(&scratch.root());
    let first = store.put_lesson(scope("ws_a", "build"), "lsn_1", put(1))?;
    assert_eq!(
        store.put_lesson(scope("ws_a", "build"), "lsn_1", put(2)),
        Err(StoreError::Conflict)
    );
    let next = VersionedPut {
        expected_rv: Some(first),
        ..put(3)
    };
    assert_eq!(store.put_lesson(scope("ws_a", "build"), "lsn_1", next)?, 2);
    Ok(())
}

#[test]
fn the_body_is_sealed_at_rest() -> Checked {
    let scratch = ScratchDir::new("lesson-sealed");
    let root = scratch.root();
    let mut store = open(&root);
    store.put_lesson(scope("ws_a", "build"), "lsn_1", put(1))?;
    drop(store);
    let stored: Vec<u8> = raw(&root).query_row(
        "SELECT body FROM harness_lesson WHERE id = 'lsn_1'",
        [],
        |row| row.get(0),
    )?;
    let text = String::from_utf8_lossy(&stored);
    assert!(!text.contains("flaky"));
    assert!(!text.contains("one file at a time"));
    Ok(())
}

#[test]
fn a_row_moved_to_another_id_does_not_open() -> Checked {
    let scratch = ScratchDir::new("lesson-moved");
    let root = scratch.root();
    let mut store = open(&root);
    store.put_lesson(scope("ws_a", "build"), "lsn_1", put(1))?;
    drop(store);
    raw(&root).execute(
        "UPDATE harness_lesson SET id = 'lsn_9' WHERE id = 'lsn_1'",
        [],
    )?;
    let store = open(&root);
    assert!(store.lessons("ws_a", None).is_err());
    Ok(())
}

#[test]
fn deleting_and_purging_remove_only_what_they_name() -> Checked {
    let scratch = ScratchDir::new("lesson-delete");
    let mut store = open(&scratch.root());
    for (workspace, persona, id) in [
        ("ws_a", "build", "lsn_1"),
        ("ws_a", "build", "lsn_2"),
        ("ws_a", "review", "lsn_3"),
        ("ws_b", "build", "lsn_4"),
    ] {
        store.put_lesson(scope(workspace, persona), id, put(1))?;
    }
    assert!(!store.delete_lesson("ws_b", "lsn_1")?);
    assert!(store.delete_lesson("ws_a", "lsn_1")?);
    assert_eq!(store.purge_lessons(Some("ws_a"), Some("build"))?, 1);
    assert_eq!(ids(&store, "ws_a", None)?, vec!["lsn_3"]);
    assert_eq!(store.purge_lessons(Some("ws_a"), None)?, 1);
    assert_eq!(store.purge_lessons(None, Some("build"))?, 1);
    assert!(ids(&store, "ws_b", None)?.is_empty());
    store.put_lesson(scope("ws_c", "plan"), "lsn_5", put(1))?;
    assert_eq!(store.purge_lessons(None, None)?, 1);
    Ok(())
}

#[test]
fn lesson_ids_are_checked() {
    let scratch = ScratchDir::new("lesson-ids");
    let mut store = open(&scratch.root());
    assert!(matches!(
        store.put_lesson(scope("ws_a", "build"), "../x", put(1)),
        Err(StoreError::InvalidInput(_))
    ));
}
