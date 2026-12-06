#![allow(dead_code, clippy::unwrap_used)]

use std::path::{Path, PathBuf};

use ellmgate_engine_store::{
    FaultLatch, FilesystemKind, NewMessage, NewSession, Role, RowCipher, SessionOrigin, Store,
    StoreKey, StoreOptions, StoreResult,
};

pub const WORKSPACE: &str = "ws_test";
pub const SESSION: &str = "sn_0000000000000000000000test";

pub struct ScratchDir {
    path: PathBuf,
}

impl ScratchDir {
    pub fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).unwrap();
        let path = std::env::temp_dir().join(format!(
            "ellmgate-store-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    pub fn root(&self) -> PathBuf {
        self.path.join("root")
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

pub fn local_probe(_: &Path) -> StoreResult<FilesystemKind> {
    Ok(FilesystemKind::Local)
}

pub fn test_key() -> [u8; 32] {
    let mut key = [0u8; 32];
    for (index, byte) in key.iter_mut().enumerate() {
        *byte = u8::try_from(index).unwrap().wrapping_mul(7).wrapping_add(3);
    }
    key
}

pub fn cipher_with(key: [u8; 32], root_id: [u8; 32], binding: &[u8]) -> RowCipher {
    RowCipher::new(StoreKey::from_bytes(key), root_id, binding.to_vec())
}

pub fn cipher() -> RowCipher {
    cipher_with(test_key(), [9u8; 32], b"{\"kind\":\"local\"}")
}

pub fn options() -> StoreOptions {
    let mut options = StoreOptions::new("test-engine");
    options.probe = local_probe;
    options
}

pub fn open(root: &Path) -> Store {
    Store::open(root, cipher(), options()).unwrap()
}

pub fn open_with_fault(root: &Path, fault: std::sync::Arc<FaultLatch>) -> Store {
    let mut options = options();
    options.fault = fault;
    Store::open(root, cipher(), options).unwrap()
}

pub fn create_session(store: &mut Store, id: &str) {
    store
        .create_session(NewSession {
            id,
            workspace_id: WORKSPACE,
            parent_id: None,
            created_ms: 1_000,
            updated_ms: 1_000,
            origin: SessionOrigin::Local,
            body: br#"{"v":1,"title":"t"}"#,
        })
        .unwrap();
}

pub fn unique_id(tag: &str) -> String {
    let mut random = [0u8; 12];
    getrandom::getrandom(&mut random).unwrap();
    format!("{tag}_{}", hex::encode(random))
}

pub fn append(store: &mut Store, session: &str, body: &[u8]) -> (String, i64) {
    let id = unique_id("mg");
    let appended = store
        .append_message(
            WORKSPACE,
            session,
            NewMessage {
                id: &id,
                role: Role::User,
                created_ms: 2_000,
                body,
            },
        )
        .unwrap();
    (id, appended.seq)
}

pub fn raw(root: &Path) -> rusqlite::Connection {
    let conn = rusqlite::Connection::open(Store::database_path(root)).unwrap();
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    conn
}
