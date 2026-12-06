#![allow(clippy::unwrap_used)]

mod common;

use std::io::{Seek, SeekFrom, Write};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use ellmgate_engine_store::{FaultLatch, Store, StoreError, StoreOptions};

fn short_busy(fault: Arc<FaultLatch>) -> StoreOptions {
    let mut options = StoreOptions::new("test-engine");
    options.probe = local_probe;
    options.busy_timeout = Duration::from_millis(50);
    options.fault = fault;
    options
}

#[test]
fn a_file_that_is_not_a_database_is_confirmed_corrupt_at_open() {
    let scratch = ScratchDir::new("corrupt-notadb");
    let root = scratch.root();
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(Store::database_path(&root), vec![0x5au8; 8192]).unwrap();
    let fault = Arc::new(FaultLatch::new());
    let error = Store::open(&root, cipher(), short_busy(fault.clone()))
        .err()
        .unwrap();
    assert_eq!(error, StoreError::Corrupt);
    assert_eq!(error.code(), "storage_corrupt");
    assert!(fault.is_faulted());
    assert!(fault.corruption_reported());
}

#[test]
fn a_database_with_a_damaged_header_is_confirmed_corrupt_at_open() {
    let scratch = ScratchDir::new("corrupt-header");
    let root = scratch.root();
    drop(open(&root));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .open(Store::database_path(&root))
        .unwrap();
    file.seek(SeekFrom::Start(0)).unwrap();
    file.write_all(b"not a sqlite header!").unwrap();
    drop(file);
    let error = Store::open(&root, cipher(), short_busy(Arc::new(FaultLatch::new())))
        .err()
        .unwrap();
    assert_eq!(error, StoreError::Corrupt);
}

#[test]
fn a_locked_database_at_open_is_busy_and_never_corrupt() {
    let scratch = ScratchDir::new("corrupt-busy");
    let root = scratch.root();
    drop(open(&root));
    let blocker = raw(&root);
    blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
    let fault = Arc::new(FaultLatch::new());
    let error = Store::open(&root, cipher(), short_busy(fault.clone()))
        .err()
        .unwrap();
    assert_eq!(error, StoreError::Busy);
    assert!(!error.latches_fault());
    assert!(!fault.corruption_reported());
    blocker.execute_batch("ROLLBACK").unwrap();
    assert!(Store::open(&root, cipher(), short_busy(Arc::new(FaultLatch::new()))).is_ok());
}

#[test]
fn a_healthy_database_reopens_without_a_corruption_report() {
    let scratch = ScratchDir::new("corrupt-healthy");
    let root = scratch.root();
    drop(open(&root));
    let fault = Arc::new(FaultLatch::new());
    assert!(Store::open(&root, cipher(), short_busy(fault.clone())).is_ok());
    assert!(!fault.is_faulted());
    assert!(!fault.corruption_reported());
}
