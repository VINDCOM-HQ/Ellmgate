use ellmgate_engine_store::{LEASE_TTL_MS, LeaseState, now_ms};

use super::{SqliteRepository, process_holder};
use crate::store::error::RepoResult;
use crate::store::repository::TurnLeases;

impl TurnLeases for SqliteRepository {
    fn acquire_turn(&self, workspace: &str, session_id: &str) -> RepoResult<()> {
        let holder = process_holder()?;
        self.run("acquire_turn_lease", |store| {
            store.acquire_turn_lease(workspace, session_id, holder, now_ms(), LEASE_TTL_MS)?;
            Ok(())
        })
    }

    fn renew_turn(&self, session_id: &str) -> RepoResult<LeaseState> {
        let holder = process_holder()?;
        self.run("renew_turn_lease", |store| {
            Ok(store.renew_turn_lease(session_id, holder, now_ms(), LEASE_TTL_MS)?)
        })
    }

    fn release_turn(&self, session_id: &str) -> RepoResult<bool> {
        let holder = process_holder()?;
        self.run("release_turn_lease", |store| {
            Ok(store.release_turn_lease(session_id, holder)?)
        })
    }

    fn request_turn_cancel(&self, workspace: &str, session_id: &str) -> RepoResult<bool> {
        self.run("cancel_turn", |store| {
            Ok(store.request_turn_cancel(workspace, session_id, now_ms())?)
        })
    }

    fn live_turn_leases(&self) -> RepoResult<Vec<String>> {
        self.run("read_turn_lease", |store| {
            Ok(store.live_turn_leases(now_ms())?)
        })
    }

    fn turn_lease_is_live(&self, session_id: &str) -> RepoResult<bool> {
        self.run("read_turn_lease", |store| {
            Ok(store.turn_lease_is_live(session_id, now_ms())?)
        })
    }
}
