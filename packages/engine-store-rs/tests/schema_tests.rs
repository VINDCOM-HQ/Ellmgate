#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use ellmgate_engine_store::migrations::validate;
use ellmgate_engine_store::{
    FilesystemKind, LockMode, MIGRATIONS, Migration, SCHEMA_VERSION, Store, StoreError, StoreLock,
    StoreResult,
};

static WITH_SECOND: &[Migration] = &[
    MIGRATIONS[0],
    MIGRATIONS[1],
    Migration {
        version: 3,
        name: "extra",
        sql: "CREATE TABLE extra (id TEXT PRIMARY KEY) STRICT;",
    },
];

static GAPPED: &[Migration] = &[
    MIGRATIONS[0],
    MIGRATIONS[1],
    Migration {
        version: 4,
        name: "gap",
        sql: "CREATE TABLE gap (id TEXT PRIMARY KEY) STRICT;",
    },
];

fn table_names(root: &std::path::Path) -> Vec<String> {
    let conn = raw(root);
    let mut statement = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap();
    statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
fn a_fresh_store_has_schema_two_and_only_the_planned_tables() {
    let scratch = ScratchDir::new("fresh");
    let root = scratch.root();
    let store = open(&root);
    assert_eq!(SCHEMA_VERSION, 2);
    assert_eq!(store.schema_version().unwrap(), 2);
    assert_eq!(store.applied_migrations().unwrap(), vec![1, 2]);
    assert!(!store.is_read_only());
    assert_eq!(
        table_names(&root),
        vec![
            "block",
            "checkpoint",
            "harness_lesson",
            "memory_fact",
            "message",
            "meta",
            "schema_migration",
            "session",
            "session_lease",
            "session_state",
            "workspace",
        ]
    );
    let names = table_names(&root);
    assert!(!names.iter().any(|name| name.contains("automation")
        || name.contains("alias")
        || name.starts_with("legacy")
        || name.contains("recovery")));
}

#[test]
fn the_database_uses_wal_and_records_its_identity() {
    let scratch = ScratchDir::new("wal");
    let root = scratch.root();
    let store = open(&root);
    let conn = raw(&root);
    let mode: String = conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode, "wal");
    let format: String = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'store_format'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(format, "ellmgate.store");
    let id: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'store_id'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(id, store.store_id());
    assert_eq!(id.len(), 36);
    drop(store);
    assert_eq!(open(&root).store_id(), id);
}

#[test]
fn migrations_apply_once_and_in_order() {
    let scratch = ScratchDir::new("migrate");
    let root = scratch.root();
    drop(open(&root));
    let mut upgraded = options();
    upgraded.migrations = WITH_SECOND;
    let store = Store::open(&root, cipher(), upgraded).unwrap();
    assert_eq!(store.schema_version().unwrap(), 3);
    assert_eq!(store.applied_migrations().unwrap(), vec![1, 2, 3]);
    drop(store);
    let mut again = options();
    again.migrations = WITH_SECOND;
    let store = Store::open(&root, cipher(), again).unwrap();
    assert_eq!(store.applied_migrations().unwrap(), vec![1, 2, 3]);
    assert!(table_names(&root).contains(&"extra".to_owned()));
}

static FIRST_ONLY: &[Migration] = &[MIGRATIONS[0]];

#[test]
fn a_schema_one_store_gains_the_lesson_table_on_upgrade() {
    let scratch = ScratchDir::new("upgrade-lessons");
    let root = scratch.root();
    let mut first = options();
    first.migrations = FIRST_ONLY;
    drop(Store::open(&root, cipher(), first).unwrap());
    assert!(!table_names(&root).contains(&"harness_lesson".to_owned()));
    let store = open(&root);
    assert_eq!(store.applied_migrations().unwrap(), vec![1, 2]);
    assert!(table_names(&root).contains(&"harness_lesson".to_owned()));
}

#[test]
fn migration_lists_with_gaps_are_refused() {
    assert!(validate(MIGRATIONS).is_ok());
    assert!(validate(GAPPED).is_err());
    assert!(validate(&[]).is_err());
    let scratch = ScratchDir::new("gap");
    let mut gapped = options();
    gapped.migrations = GAPPED;
    assert!(matches!(
        Store::open(&scratch.root(), cipher(), gapped),
        Err(StoreError::InvalidInput(_))
    ));
}

#[test]
fn a_newer_schema_opens_read_only_and_refuses_writes() {
    let scratch = ScratchDir::new("newer");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    drop(store);
    raw(&root).pragma_update(None, "user_version", 7).unwrap();
    let mut store = open(&root);
    assert!(store.is_read_only());
    assert!(store.session(WORKSPACE, SESSION).unwrap().is_some());
    let error = store.delete_session(WORKSPACE, SESSION).unwrap_err();
    assert_eq!(
        error,
        StoreError::NewerSchema {
            found: 7,
            supported: 2
        }
    );
    assert_eq!(error.code(), "storage_newer_schema");
    assert!(!store.fault().is_faulted());
    assert_eq!(store.applied_migrations().unwrap(), vec![1, 2]);
}

#[test]
fn a_running_store_stops_writing_when_another_process_upgrades_the_schema() {
    let scratch = ScratchDir::new("upgrade");
    let root = scratch.root();
    let mut store = open(&root);
    create_session(&mut store, SESSION);
    raw(&root).pragma_update(None, "user_version", 3).unwrap();
    let error = store.delete_session(WORKSPACE, SESSION).unwrap_err();
    assert_eq!(error.code(), "storage_newer_schema");
    assert!(store.is_read_only());
    assert!(store.session(WORKSPACE, SESSION).unwrap().is_some());
}

#[test]
fn a_database_copied_from_another_root_is_refused() {
    let scratch = ScratchDir::new("copied");
    let root = scratch.root();
    let store = open(&root);
    let id = store.store_id().to_owned();
    drop(store);
    let mut expected = options();
    expected.expected_store_id = Some(id);
    assert!(Store::open(&root, cipher(), expected).is_ok());
    let mut mismatched = options();
    mismatched.expected_store_id = Some("00000000-0000-4000-8000-000000000000".to_owned());
    let error = Store::open(&root, cipher(), mismatched).err().unwrap();
    assert_eq!(error, StoreError::StoreIdMismatch);
    assert!(error.latches_fault());
}

#[test]
fn a_file_that_is_not_a_database_latches_the_fault() {
    let scratch = ScratchDir::new("notadb");
    let root = scratch.root();
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(Store::database_path(&root), vec![0x5au8; 8192]).unwrap();
    let error = Store::open(&root, cipher(), options()).err().unwrap();
    assert_eq!(error, StoreError::Corrupt);
    assert!(error.latches_fault());
}

fn nfs_probe(_: &std::path::Path) -> StoreResult<FilesystemKind> {
    Ok(FilesystemKind::Network("nfs".to_owned()))
}

#[test]
fn a_network_filesystem_is_refused_before_anything_is_created() {
    let scratch = ScratchDir::new("nfs");
    let root = scratch.root();
    let mut remote = options();
    remote.probe = nfs_probe;
    let error = Store::open(&root, cipher(), remote).err().unwrap();
    assert_eq!(
        error,
        StoreError::UnsupportedFilesystem {
            filesystem: "nfs".to_owned()
        }
    );
    assert_eq!(error.code(), "storage_unsupported_filesystem");
    assert!(!root.exists());
}

#[test]
fn the_maintenance_lock_is_exclusive_across_handles() {
    let scratch = ScratchDir::new("lock");
    let root = scratch.root();
    drop(open(&root));
    let held = StoreLock::acquire(&root, LockMode::Exclusive).unwrap();
    assert!(
        StoreLock::try_acquire(&root, LockMode::Exclusive)
            .unwrap()
            .is_none()
    );
    assert!(
        StoreLock::try_acquire(&root, LockMode::Shared)
            .unwrap()
            .is_none()
    );
    held.release().unwrap();
    let shared = StoreLock::try_acquire(&root, LockMode::Shared)
        .unwrap()
        .unwrap();
    let second = StoreLock::try_acquire(&root, LockMode::Shared)
        .unwrap()
        .unwrap();
    assert_eq!(shared.mode(), LockMode::Shared);
    assert!(
        StoreLock::try_acquire(&root, LockMode::Exclusive)
            .unwrap()
            .is_none()
    );
    drop(second);
    drop(shared);
    assert!(
        StoreLock::try_acquire(&root, LockMode::Exclusive)
            .unwrap()
            .is_some()
    );
}

#[test]
fn a_fresh_database_takes_the_store_id_it_is_given() {
    let scratch = ScratchDir::new("freshid");
    let root = scratch.root();
    let wanted = ellmgate_engine_store::new_store_id().unwrap();
    let mut first = options();
    first.fresh_store_id = Some(wanted.clone());
    let store = Store::open(&root, cipher(), first).unwrap();
    assert_eq!(store.store_id(), wanted);
    drop(store);
    let mut again = options();
    again.fresh_store_id = Some(ellmgate_engine_store::new_store_id().unwrap());
    again.expected_store_id = Some(wanted.clone());
    assert_eq!(
        Store::open(&root, cipher(), again).unwrap().store_id(),
        wanted
    );
}

#[cfg(target_os = "windows")]
#[test]
fn a_store_on_a_unc_share_is_refused_by_the_real_probe() {
    let root = std::path::Path::new(r"\\ellmgate-unreachable-host\share\store");
    let mut real = options();
    real.probe = ellmgate_engine_store::probe_filesystem;
    let error = Store::open(root, cipher(), real).err().unwrap();
    assert_eq!(
        error,
        StoreError::UnsupportedFilesystem {
            filesystem: "unc".to_owned()
        }
    );
}
