use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use zeroize::Zeroizing;

use crate::crypto::{RowCipher, RowContext};
use crate::error::{StoreError, StoreResult};
use crate::faults::{FaultLatch, latch_crypto, map_sql};
use crate::fs_probe::{FilesystemProbe, probe_filesystem, refuse_network};
use crate::lock::{LockMode, StoreLock};
use crate::migrations::{MIGRATIONS, Migration, MigrationRun, SchemaOutcome, apply, user_version};
use crate::private_fs::{create_private_file, prepare_private_root};

pub const DATABASE_FILE: &str = "ellmgate.db";
pub const STORE_FORMAT: &str = "ellmgate.store";
pub const BODY_VERSION: u16 = 1;
pub const DEFAULT_BUSY_TIMEOUT: Duration = Duration::from_millis(5000);
pub const MAX_ID_LEN: usize = 128;

pub struct StoreOptions {
    pub engine: String,
    pub expected_store_id: Option<String>,
    pub fresh_store_id: Option<String>,
    pub probe: FilesystemProbe,
    pub fault: Arc<FaultLatch>,
    pub migrations: &'static [Migration],
    pub busy_timeout: Duration,
}

impl StoreOptions {
    pub fn new(engine: impl Into<String>) -> Self {
        Self {
            engine: engine.into(),
            expected_store_id: None,
            fresh_store_id: None,
            probe: probe_filesystem,
            fault: Arc::new(FaultLatch::new()),
            migrations: MIGRATIONS,
            busy_timeout: DEFAULT_BUSY_TIMEOUT,
        }
    }
}

pub struct Store {
    conn: Connection,
    cipher: RowCipher,
    fault: Arc<FaultLatch>,
    newer_schema: Option<(i64, i64)>,
    supported: i64,
    store_id: String,
    root: PathBuf,
}

#[derive(Clone, Copy)]
pub(crate) struct Ctx<'a> {
    pub conn: &'a Connection,
    pub cipher: &'a RowCipher,
    pub fault: &'a FaultLatch,
}

impl Ctx<'_> {
    pub fn sql<T>(&self, result: rusqlite::Result<T>) -> StoreResult<T> {
        map_sql(self.fault, result)
    }

    pub fn seal(&self, table: &str, id: &str, rv: u64, plaintext: &[u8]) -> StoreResult<Vec<u8>> {
        self.cipher.seal_row(row(table, id, rv), plaintext)
    }

    pub fn open(
        &self,
        table: &str,
        id: &str,
        rv: i64,
        sealed: &[u8],
    ) -> StoreResult<Zeroizing<Vec<u8>>> {
        let rv = u64::try_from(rv).map_err(|_| self.fault.latch(Some(table)))?;
        latch_crypto(
            self.fault,
            table,
            self.cipher.open_row(row(table, id, rv), sealed),
        )
    }
}

fn row<'a>(table: &'a str, id: &'a str, rv: u64) -> RowContext<'a> {
    RowContext {
        table,
        id,
        rv,
        body_version: BODY_VERSION,
    }
}

pub struct Txn<'a>(pub(crate) Ctx<'a>);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

pub fn random_token(bytes: usize) -> StoreResult<String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer)
        .map_err(|_| StoreError::Io("the random source is unavailable".to_owned()))?;
    Ok(hex::encode(buffer))
}

pub fn new_store_id() -> StoreResult<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| StoreError::Io("the random source is unavailable".to_owned()))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let text = hex::encode(bytes);
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &text[0..8],
        &text[8..12],
        &text[12..16],
        &text[16..20],
        &text[20..32]
    ))
}

fn valid_store_id(id: &str) -> StoreResult<String> {
    let valid = id.len() == 36
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-');
    if valid {
        Ok(id.to_ascii_lowercase())
    } else {
        Err(StoreError::InvalidInput("store ids are UUIDs"))
    }
}

pub fn validate_id(id: &str) -> StoreResult<()> {
    let valid = !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'));
    if valid {
        Ok(())
    } else {
        Err(StoreError::InvalidInput(
            "record ids must be short ASCII tokens",
        ))
    }
}

fn open_connection(path: &Path, options: &StoreOptions) -> StoreResult<Connection> {
    let conn = map_sql(
        &options.fault,
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ),
    )?;
    map_sql(&options.fault, conn.busy_timeout(options.busy_timeout))?;
    let mode: String = map_sql(
        &options.fault,
        conn.pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0)),
    )?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(StoreError::Sqlite(format!(
            "the session store could not enable WAL (got {mode})"
        )));
    }
    for (name, value) in [
        ("synchronous", "NORMAL"),
        ("foreign_keys", "ON"),
        ("trusted_schema", "OFF"),
        ("cell_size_check", "ON"),
        ("secure_delete", "ON"),
    ] {
        map_sql(&options.fault, conn.pragma_update(None, name, value))?;
    }
    Ok(conn)
}

fn read_meta(conn: &Connection, fault: &FaultLatch, key: &str) -> StoreResult<Option<String>> {
    map_sql(
        fault,
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional(),
    )
}

impl Store {
    pub fn database_path(root: &Path) -> PathBuf {
        root.join(DATABASE_FILE)
    }

    pub fn open(root: &Path, cipher: RowCipher, options: StoreOptions) -> StoreResult<Self> {
        let fault = Arc::clone(&options.fault);
        Self::open_unconfirmed(root, cipher, options).map_err(|error| {
            crate::corruption::confirmed_at_open(&fault, &Self::database_path(root), error)
        })
    }

    fn open_unconfirmed(
        root: &Path,
        cipher: RowCipher,
        options: StoreOptions,
    ) -> StoreResult<Self> {
        options.fault.check()?;
        refuse_network((options.probe)(root)?)?;
        prepare_private_root(root)?;
        let lock = StoreLock::acquire(root, LockMode::Exclusive)?;
        let path = Self::database_path(root);
        create_private_file(&path)?;
        let mut conn = open_connection(&path, &options)?;
        let fresh_meta = [
            ("store_format", STORE_FORMAT.to_owned()),
            (
                "store_id",
                match &options.fresh_store_id {
                    Some(id) => valid_store_id(id)?,
                    None => new_store_id()?,
                },
            ),
            ("created_ms", now_ms().to_string()),
        ];
        let outcome = apply(
            &mut conn,
            &options.fault,
            &MigrationRun {
                migrations: options.migrations,
                engine: &options.engine,
                now_ms: now_ms(),
                fresh_meta: &fresh_meta,
            },
        )?;
        lock.release()?;
        let (newer_schema, supported) = match outcome {
            SchemaOutcome::Current { version, .. } => (None, version),
            SchemaOutcome::Newer { found, supported } => (Some((found, supported)), supported),
        };
        let format = read_meta(&conn, &options.fault, "store_format")?;
        let store_id = read_meta(&conn, &options.fault, "store_id")?;
        let store_id = match (format.as_deref(), store_id) {
            (Some(STORE_FORMAT), Some(store_id)) => store_id,
            _ => return Err(options.fault.latch(Some("meta"))),
        };
        if let Some(expected) = &options.expected_store_id
            && expected != &store_id
        {
            options.fault.latch(Some("meta"));
            return Err(StoreError::StoreIdMismatch);
        }
        Ok(Self {
            conn,
            cipher,
            fault: options.fault,
            newer_schema,
            supported,
            store_id,
            root: root.to_path_buf(),
        })
    }

    pub fn store_id(&self) -> &str {
        &self.store_id
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn fault(&self) -> &Arc<FaultLatch> {
        &self.fault
    }

    pub fn is_read_only(&self) -> bool {
        self.newer_schema.is_some()
    }

    pub fn schema_version(&self) -> StoreResult<i64> {
        user_version(&self.conn, &self.fault)
    }

    pub fn applied_migrations(&self) -> StoreResult<Vec<i64>> {
        let ctx = self.ctx();
        let mut statement = ctx.sql(
            self.conn
                .prepare("SELECT version FROM schema_migration ORDER BY version"),
        )?;
        let rows = ctx.sql(statement.query_map([], |row| row.get(0)))?;
        rows.map(|value| ctx.sql(value)).collect()
    }

    pub fn checkpoint_wal(&self) -> StoreResult<()> {
        self.fault.check()?;
        map_sql(
            &self.fault,
            self.conn
                .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(())),
        )
    }

    pub(crate) fn ctx(&self) -> Ctx<'_> {
        Ctx {
            conn: &self.conn,
            cipher: &self.cipher,
            fault: &self.fault,
        }
    }

    pub(crate) fn read<T>(&self, work: impl FnOnce(&Ctx<'_>) -> StoreResult<T>) -> StoreResult<T> {
        self.fault.check()?;
        work(&self.ctx())
    }

    pub fn transaction<T>(
        &mut self,
        work: impl FnOnce(&Txn<'_>) -> StoreResult<T>,
    ) -> StoreResult<T> {
        self.write(|ctx| work(&Txn(*ctx)))
    }

    fn newer_schema_error(&self) -> Option<StoreError> {
        self.newer_schema
            .map(|(found, supported)| StoreError::NewerSchema { found, supported })
    }

    pub(crate) fn write<T>(
        &mut self,
        work: impl FnOnce(&Ctx<'_>) -> StoreResult<T>,
    ) -> StoreResult<T> {
        self.fault.check()?;
        if let Some(error) = self.newer_schema_error() {
            return Err(error);
        }
        let tx = map_sql(
            &self.fault,
            self.conn
                .transaction_with_behavior(TransactionBehavior::Immediate),
        )?;
        let found = user_version(&tx, &self.fault)?;
        if found > self.supported {
            drop(tx);
            self.newer_schema = Some((found, self.supported));
            return Err(StoreError::NewerSchema {
                found,
                supported: self.supported,
            });
        }
        let ctx = Ctx {
            conn: &tx,
            cipher: &self.cipher,
            fault: &self.fault,
        };
        let value = work(&ctx)?;
        map_sql(&self.fault, tx.commit())?;
        Ok(value)
    }
}
