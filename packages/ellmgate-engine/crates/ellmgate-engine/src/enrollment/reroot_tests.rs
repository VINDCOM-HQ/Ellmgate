use std::cell::RefCell;

use super::*;
use crate::config_signature::PublicKey;
use crate::enrollment::console_scoped::read_console_scoped_unlocked;

const NAMESPACES: Namespaces = Namespaces {
    current: "anchor-test-v2",
};

const STEPS: [RerootStep; 8] = [
    RerootStep::Pending,
    RerootStep::CachedConfigRemoved,
    RerootStep::BearerDropped,
    RerootStep::ConfigEtagCleared,
    RerootStep::DeviceCredentialForgotten,
    RerootStep::IdentityCacheCleared,
    RerootStep::AnchorSaved,
    RerootStep::Completed,
];

#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct DeviceState {
    bearer: Option<&'static str>,
    config_etag: Option<&'static str>,
    device_credential: Option<&'static str>,
    identity_cache: Option<&'static str>,
    cached_config: Option<&'static str>,
}

impl DeviceState {
    fn deployment_a() -> Self {
        Self {
            bearer: Some("bearer-a"),
            config_etag: Some("etag-a"),
            device_credential: Some("device-a"),
            identity_cache: Some("identity-a"),
            cached_config: Some("config-a"),
        }
    }
}

struct FakeDevice(RefCell<DeviceState>);

impl RerootEffects for FakeDevice {
    fn drop_bearer(&self) {
        self.0.borrow_mut().bearer = None;
    }

    fn clear_config_etag(&self) {
        self.0.borrow_mut().config_etag = None;
    }

    fn forget_device_credential(&self, _: &AdminConsole) -> anyhow::Result<()> {
        self.0.borrow_mut().device_credential = None;
        Ok(())
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        self.0.borrow_mut().identity_cache = None;
        Ok(())
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        self.0.borrow_mut().cached_config = None;
        Ok(())
    }
}

fn console() -> AdminConsole {
    AdminConsole::parse("https://console.example.com").expect("console")
}

fn anchor(letter: char, deployment: &str) -> TrustAnchor {
    TrustAnchor {
        deployment_id: Some(deployment.to_string()),
        ..TrustAnchor::from_key(PublicKey {
            kid: format!("k1_{}", letter.to_string().repeat(16)),
            public_key: letter.to_string().repeat(43),
        })
    }
}

fn fresh_store(label: &'static str) -> SecureStore {
    let store = crate::test_store::thread_store(label, "reroot-test", [0x42; 32]).expect("store");
    for key in store.list_all().expect("list") {
        let parts: Vec<&str> = key.iter().map(String::as_str).collect();
        store.remove(&parts).expect("clear");
    }
    store
}

fn stored(store: &SecureStore) -> Option<TrustAnchor> {
    read_console_scoped_unlocked(store, NAMESPACES, &console(), TrustAnchor::is_valid)
        .expect("read anchor")
}

fn no_faults(_: RerootStep) -> anyhow::Result<()> {
    Ok(())
}

#[test]
fn a_reroot_invalidates_everything_from_the_old_deployment_and_saves_the_new_anchor() {
    let store = fresh_store("reroot-complete");
    let target = console();
    write_console_scoped_unlocked(&store, NAMESPACES, &target, &anchor('A', "deployment-a"))
        .expect("seed");
    let device = FakeDevice(RefCell::new(DeviceState::deployment_a()));
    let reroot = Reroot {
        store: &store,
        namespaces: NAMESPACES,
        console: &target,
        effects: &device,
    };
    let saved = reroot
        .begin(anchor('B', "deployment-b"), &mut no_faults)
        .expect("reroot");
    assert_eq!(saved, anchor('B', "deployment-b"));
    assert_eq!(stored(&store), Some(anchor('B', "deployment-b")));
    assert_eq!(*device.0.borrow(), DeviceState::default());
    assert_eq!(
        reroot.resume(&mut no_faults).expect("nothing pending"),
        None
    );
}

#[test]
fn a_reroot_interrupted_at_any_step_ends_fully_on_the_new_deployment_after_resume() {
    for failing in STEPS {
        let store = fresh_store("reroot-fault");
        let target = console();
        write_console_scoped_unlocked(&store, NAMESPACES, &target, &anchor('A', "deployment-a"))
            .expect("seed");
        let device = FakeDevice(RefCell::new(DeviceState::deployment_a()));
        let reroot = Reroot {
            store: &store,
            namespaces: NAMESPACES,
            console: &target,
            effects: &device,
        };
        let mut crash = |step: RerootStep| -> anyhow::Result<()> {
            if step == failing {
                anyhow::bail!("simulated crash at {step:?}");
            }
            Ok(())
        };
        assert!(
            reroot
                .begin(anchor('B', "deployment-b"), &mut crash)
                .is_err(),
            "{failing:?}"
        );
        let resumed = reroot.resume(&mut no_faults).expect("resume");
        if failing == RerootStep::Completed {
            assert_eq!(resumed, None, "{failing:?}");
        } else {
            assert_eq!(resumed, Some(anchor('B', "deployment-b")), "{failing:?}");
        }
        assert_eq!(
            stored(&store),
            Some(anchor('B', "deployment-b")),
            "{failing:?}"
        );
        assert_eq!(*device.0.borrow(), DeviceState::default(), "{failing:?}");
        assert_eq!(reroot.resume(&mut no_faults).expect("idempotent"), None);
    }
}

#[test]
fn a_corrupt_pending_reroot_is_discarded_without_touching_the_device() {
    let store = fresh_store("reroot-corrupt");
    let target = console();
    write_console_scoped_unlocked(&store, NAMESPACES, &target, &anchor('A', "deployment-a"))
        .expect("seed");
    let key = pending_key(&target);
    store
        .write_json(
            &[&key[0], &key[1]],
            &serde_json::json!({ "anchor": { "v": 2, "keys": [] } }),
        )
        .expect("seed corrupt marker");
    let device = FakeDevice(RefCell::new(DeviceState::deployment_a()));
    let reroot = Reroot {
        store: &store,
        namespaces: NAMESPACES,
        console: &target,
        effects: &device,
    };
    assert_eq!(reroot.resume(&mut no_faults).expect("recovered"), None);
    assert_eq!(*device.0.borrow(), DeviceState::deployment_a());
    assert_eq!(stored(&store), Some(anchor('A', "deployment-a")));
    assert_eq!(
        store
            .read_json::<serde_json::Value>(&[&key[0], &key[1]])
            .expect("read"),
        None
    );
}

#[test]
fn an_invalid_target_anchor_is_refused_before_anything_changes() {
    let store = fresh_store("reroot-invalid");
    let target = console();
    let device = FakeDevice(RefCell::new(DeviceState::deployment_a()));
    let reroot = Reroot {
        store: &store,
        namespaces: NAMESPACES,
        console: &target,
        effects: &device,
    };
    let invalid = TrustAnchor {
        keys: Vec::new(),
        ..anchor('B', "deployment-b")
    };
    assert!(reroot.begin(invalid, &mut no_faults).is_err());
    assert_eq!(*device.0.borrow(), DeviceState::deployment_a());
    assert_eq!(
        reroot.resume(&mut no_faults).expect("nothing pending"),
        None
    );
}
