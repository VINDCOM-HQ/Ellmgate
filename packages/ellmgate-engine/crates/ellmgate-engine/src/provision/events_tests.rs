use serde_json::Value;

use super::test_support::{sample_bootstrap, typed};
use super::write::ConfigBinding;
use super::write_then_confirm;
use crate::event_hub;

struct ManagedDir {
    root: std::path::PathBuf,
    _managed: crate::enrollment::console::ManagedDirScope,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl ManagedDir {
    fn dir(&self) -> std::path::PathBuf {
        self.root.join("managed")
    }

    fn new(label: &str) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let root = std::env::temp_dir().join(format!(
            "ellmgate-provision-events-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        let managed = root.join("managed");
        std::fs::create_dir_all(&managed).expect("managed dir");
        std::fs::write(
            managed.join(crate::local_integrity::TEST_KEY_FILE),
            "device-integrity-key-0000000000000000",
        )
        .expect("integrity key");
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
        Self {
            root,
            _managed: managed_scope,
            _lock: lock,
        }
    }
}

impl Drop for ManagedDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn binding() -> ConfigBinding {
    ConfigBinding {
        deployment_id: String::from("tenant-1"),
        enrollment_id: None,
    }
}

fn drain_provision_updates(
    receiver: &mut tokio::sync::broadcast::Receiver<event_hub::Notice>,
) -> usize {
    std::iter::from_fn(|| receiver.try_recv().ok())
        .filter(|event| {
            event.payload.get("type").and_then(Value::as_str)
                == Some(crate::event_kind::EventKind::ProvisioningChanged.name())
        })
        .count()
}

#[test]
fn applying_a_provisioned_config_publishes_provision_updated() {
    let managed = ManagedDir::new("applied");
    let mut receiver = event_hub::subscribe();
    assert!(
        write_then_confirm(
            &managed.dir(),
            &sample_bootstrap(),
            &typed(&sample_bootstrap()["config"]),
            &binding(),
            None,
            || Ok(true)
        )
        .is_ok()
    );
    assert!(drain_provision_updates(&mut receiver) >= 1);
}

#[test]
fn a_config_discarded_because_trust_changed_publishes_nothing() {
    let managed = ManagedDir::new("discarded");
    let mut receiver = event_hub::subscribe();
    assert!(
        write_then_confirm(
            &managed.dir(),
            &sample_bootstrap(),
            &typed(&sample_bootstrap()["config"]),
            &binding(),
            None,
            || Ok(false)
        )
        .is_err()
    );
    assert_eq!(drain_provision_updates(&mut receiver), 0);
}
