use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use anyhow::{Context, Result, anyhow, bail};
use ellmgate_engine_store::{
    FaultLatch, FilesystemProbe, LeaseHolder, RowCipher, Store, StoreError, StoreKey, StoreOptions,
    Txn, new_store_id,
};
use ellmgate_local_storage::{SecureStore, UnreadableReason};
use serde::{Deserialize, Serialize};

use super::error::{RepoError, RepoResult};

mod leases;
mod lessons;
mod records;
mod sessions;
mod transcript;

pub(crate) const SENTINEL_KEY: [&str; 2] = ["meta", "store"];
const SENTINEL_FORMAT: &str = "ellmgate.store";
const SENTINEL_SCHEMA: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Sentinel {
    pub format: String,
    pub schema: u32,
    pub database: String,
    pub store_id: String,
}

impl Sentinel {
    fn fresh() -> Result<Self> {
        Ok(Self {
            format: SENTINEL_FORMAT.to_owned(),
            schema: SENTINEL_SCHEMA,
            database: ellmgate_engine_store::DATABASE_FILE.to_owned(),
            store_id: new_store_id().map_err(|error| anyhow!("{error}"))?,
        })
    }

    fn validate(&self) -> Result<()> {
        if self.format != SENTINEL_FORMAT
            || self.database != ellmgate_engine_store::DATABASE_FILE
            || self.schema == 0
        {
            bail!("the session store sentinel does not describe this store");
        }
        Ok(())
    }
}

pub(crate) struct SqliteRepository {
    store: Mutex<Store>,
    fault: Arc<FaultLatch>,
}

pub(crate) struct OpenOptions {
    pub fault: Arc<FaultLatch>,
    pub probe: Option<FilesystemProbe>,
}

fn incompatible(message: impl std::fmt::Display) -> anyhow::Error {
    ellmgate_local_storage::unreadable::unreadable(UnreadableReason::IncompatibleData)
        .context(message.to_string())
}

pub(crate) fn check_compatible(secure: &SecureStore) -> Result<()> {
    let raw = secure
        .read_json::<serde_json::Value>(&SENTINEL_KEY)
        .context("could not read the session store sentinel")?;
    match raw {
        Some(value) => classify_sentinel(value),
        None if Store::database_path(secure.root()).exists() => Err(incompatible(
            "the session store database has no sentinel and was not created by this storage root",
        )),
        None => Ok(()),
    }
}

fn classify_sentinel(value: serde_json::Value) -> Result<()> {
    let Ok(sentinel) = serde_json::from_value::<Sentinel>(value) else {
        bail!(
            "the session store sentinel was written by a different version of Ellmgate; nothing was changed"
        );
    };
    if sentinel.schema == 0 {
        return Err(incompatible(
            "the session store sentinel was written by an older incompatible version",
        ));
    }
    sentinel.validate()
}

pub(crate) fn open(secure: &SecureStore, options: OpenOptions) -> Result<SqliteRepository> {
    let root = secure.root().to_path_buf();
    let sentinel = match secure
        .read_json::<Sentinel>(&SENTINEL_KEY)
        .context("could not read the session store sentinel")?
    {
        Some(sentinel) => {
            sentinel.validate()?;
            sentinel
        }
        None if Store::database_path(&root).exists() => {
            options.fault.latch(Some("meta"));
            bail!(
                "the session store database has no sentinel and was not created by this storage root"
            );
        }
        None => {
            let sentinel = Sentinel::fresh()?;
            secure
                .write_json(&SENTINEL_KEY, &sentinel)
                .context("could not write the session store sentinel")?;
            sentinel
        }
    };
    let material = secure.row_store_material()?;
    let cipher = RowCipher::new(
        StoreKey::from_bytes(*material.key),
        material.root_id,
        material.binding,
    );
    let mut store_options = StoreOptions::new(ellmgate_product_version::current().to_string());
    store_options.expected_store_id = Some(sentinel.store_id.clone());
    store_options.fresh_store_id = Some(sentinel.store_id);
    store_options.fault = options.fault.clone();
    if let Some(probe) = options.probe {
        store_options.probe = probe;
    }
    let store = Store::open(&root, cipher, store_options).map_err(|error| {
        crate::storage::report_store_fault("open", &options.fault, &error);
        match error {
            StoreError::StoreIdMismatch | StoreError::Corrupt => incompatible(error),
            other => anyhow!("{other}"),
        }
    })?;
    Ok(SqliteRepository {
        store: Mutex::new(store),
        fault: options.fault,
    })
}

pub(super) fn atomically<T>(
    store: &mut Store,
    work: impl FnOnce(&Txn<'_>) -> RepoResult<T>,
) -> RepoResult<T> {
    let mut refused: Option<RepoError> = None;
    let result = store.transaction(|tx| {
        work(tx).map_err(|error| match error {
            RepoError::Store(inner) => inner,
            other => {
                refused = Some(other);
                StoreError::InvalidInput("the change was refused")
            }
        })
    });
    match (result, refused) {
        (Ok(value), _) => Ok(value),
        (Err(_), Some(other)) => Err(other),
        (Err(error), None) => Err(RepoError::Store(error)),
    }
}

pub(crate) fn process_holder() -> RepoResult<&'static LeaseHolder> {
    static HOLDER: OnceLock<Option<LeaseHolder>> = OnceLock::new();
    HOLDER
        .get_or_init(|| LeaseHolder::from_token(&crate::id_mint::scratch_token()).ok())
        .as_ref()
        .ok_or(RepoError::Unavailable)
}

impl SqliteRepository {
    pub(crate) fn run<T>(
        &self,
        operation: &'static str,
        work: impl FnOnce(&mut Store) -> RepoResult<T>,
    ) -> RepoResult<T> {
        if self.fault.is_faulted() {
            crate::storage::report_store_refusal(operation, &self.fault);
            return Err(RepoError::Store(StoreError::Faulted {
                table: self.fault.table(),
            }));
        }
        let mut store = self.store.lock().unwrap_or_else(PoisonError::into_inner);
        let result = work(&mut store);
        if let Err(RepoError::Store(error)) = &result
            && error.latches_fault()
        {
            crate::storage::report_store_fault(operation, &self.fault, error);
        }
        result
    }

    #[cfg(test)]
    pub(crate) fn store_id(&self) -> String {
        self.store
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .store_id()
            .to_owned()
    }
}

#[cfg(test)]
#[path = "../sqlite_tests.rs"]
mod tests;
