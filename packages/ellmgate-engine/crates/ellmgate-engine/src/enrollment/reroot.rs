use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};

use super::anchor::TrustAnchor;
use super::console::AdminConsole;
use super::console_scoped::{Namespaces, console_key, write_console_scoped_unlocked};

const PENDING_NAMESPACE: &str = "reroot-pending";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RerootStep {
    Pending,
    CachedConfigRemoved,
    BearerDropped,
    ConfigEtagCleared,
    DeviceCredentialForgotten,
    IdentityCacheCleared,
    AnchorSaved,
    Completed,
}

pub(crate) type Checkpoint<'a> = &'a mut dyn FnMut(RerootStep) -> anyhow::Result<()>;

pub(crate) trait RerootEffects {
    fn drop_bearer(&self);
    fn clear_config_etag(&self);
    fn forget_device_credential(&self, console: &AdminConsole) -> anyhow::Result<()>;
    fn clear_identity_cache(&self) -> anyhow::Result<()>;
    fn remove_cached_config(&self) -> anyhow::Result<()>;
}

pub(crate) struct EngineEffects;

impl RerootEffects for EngineEffects {
    fn drop_bearer(&self) {
        crate::runtime_auth::drop_credential();
    }

    fn clear_config_etag(&self) {
        crate::provision::forget_config_etag();
    }

    fn forget_device_credential(&self, console: &AdminConsole) -> anyhow::Result<()> {
        crate::heartbeat_device::forget(console)
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        crate::runtime_auth::clear_identity_cache()
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        crate::provision::remove_cached_config()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PendingReroot {
    anchor: TrustAnchor,
}

fn pending_key(console: &AdminConsole) -> [String; 2] {
    [PENDING_NAMESPACE.to_string(), console_key(console)]
}

fn pending(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<Option<TrustAnchor>> {
    let key = pending_key(console);
    let Some(bytes) = store.read_bytes(&[&key[0], &key[1]])? else {
        return Ok(None);
    };
    match serde_json::from_slice::<PendingReroot>(&bytes) {
        Ok(PendingReroot { anchor }) if anchor.is_valid() => Ok(Some(anchor)),
        _ => {
            store.remove(&[&key[0], &key[1]])?;
            tracing::warn!(
                event = "deployment_reroot",
                outcome = "discarded_corrupt_marker",
                "a pending deployment re-root was unreadable and was discarded; the stored trust anchor is unchanged"
            );
            Ok(None)
        }
    }
}

pub(crate) struct Reroot<'a> {
    pub(crate) store: &'a SecureStore,
    pub(crate) namespaces: Namespaces,
    pub(crate) console: &'a AdminConsole,
    pub(crate) effects: &'a dyn RerootEffects,
}

impl Reroot<'_> {
    pub(crate) fn begin(
        &self,
        anchor: TrustAnchor,
        checkpoint: Checkpoint,
    ) -> anyhow::Result<TrustAnchor> {
        if !anchor.is_valid() {
            anyhow::bail!("a deployment re-root target is malformed");
        }
        let key = pending_key(self.console);
        self.store.write_json(
            &[&key[0], &key[1]],
            &PendingReroot {
                anchor: anchor.clone(),
            },
        )?;
        checkpoint(RerootStep::Pending)?;
        self.complete(anchor, checkpoint)
    }

    pub(crate) fn discard_pending_unless(
        &self,
        admits: impl Fn(&TrustAnchor) -> bool,
    ) -> anyhow::Result<()> {
        let Some(anchor) = pending(self.store, self.console)? else {
            return Ok(());
        };
        if admits(&anchor) {
            return Ok(());
        }
        let key = pending_key(self.console);
        self.store.remove(&[&key[0], &key[1]])?;
        tracing::warn!(
            event = "deployment_reroot",
            outcome = "discarded_unpinned_target",
            "a pending deployment re-root did not match the pinned machine enrolment policy and was discarded"
        );
        Ok(())
    }

    pub(crate) fn resume(&self, checkpoint: Checkpoint) -> anyhow::Result<Option<TrustAnchor>> {
        let Some(anchor) = pending(self.store, self.console)? else {
            return Ok(None);
        };
        tracing::info!(
            event = "deployment_reroot",
            outcome = "resumed",
            "resuming an interrupted deployment re-root"
        );
        self.complete(anchor, checkpoint).map(Some)
    }

    fn complete(&self, anchor: TrustAnchor, checkpoint: Checkpoint) -> anyhow::Result<TrustAnchor> {
        self.effects.remove_cached_config()?;
        checkpoint(RerootStep::CachedConfigRemoved)?;
        self.effects.drop_bearer();
        checkpoint(RerootStep::BearerDropped)?;
        self.effects.clear_config_etag();
        checkpoint(RerootStep::ConfigEtagCleared)?;
        self.effects.forget_device_credential(self.console)?;
        checkpoint(RerootStep::DeviceCredentialForgotten)?;
        self.effects.clear_identity_cache()?;
        checkpoint(RerootStep::IdentityCacheCleared)?;
        write_console_scoped_unlocked(self.store, self.namespaces, self.console, &anchor)?;
        checkpoint(RerootStep::AnchorSaved)?;
        let key = pending_key(self.console);
        self.store.remove(&[&key[0], &key[1]])?;
        checkpoint(RerootStep::Completed)?;
        tracing::info!(
            event = "deployment_reroot",
            outcome = "completed",
            "this device now trusts the deployment named by its newest enrolment"
        );
        Ok(anchor)
    }
}

#[cfg(test)]
#[path = "reroot_tests.rs"]
mod tests;
