use std::sync::{Arc, Mutex, PoisonError};

use anyhow::{Result, bail};

use crate::KeySource;
use crate::kek_file::{KekFile, KekFileConfig};
#[cfg(unix)]
use crate::provided_key::ProvidedKey;

pub enum KeySourceSelection {
    OperatingSystem,
    KekFile(KekFileConfig),
    #[cfg(unix)]
    ProvidedKey(ProvidedKey),
}

enum SlotState {
    Unset,
    Defaulted,
    Selected(Arc<dyn KeySource>),
}

pub(crate) struct KeySourceSlot {
    state: Mutex<SlotState>,
}

impl KeySourceSlot {
    pub(crate) const fn new() -> Self {
        Self {
            state: Mutex::new(SlotState::Unset),
        }
    }

    pub(crate) fn configure_with(
        &self,
        build: impl FnOnce() -> Result<Arc<dyn KeySource>>,
    ) -> Result<()> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match *state {
            SlotState::Unset => {
                *state = SlotState::Selected(build()?);
                Ok(())
            }
            SlotState::Defaulted => bail!(
                "the storage key source must be configured before any protected storage is opened"
            ),
            SlotState::Selected(_) => bail!("the storage key source is already configured"),
        }
    }

    pub(crate) fn resolve(
        &self,
        fallback: impl FnOnce() -> Result<Arc<dyn KeySource>>,
    ) -> Result<Arc<dyn KeySource>> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if let SlotState::Selected(source) = &*state {
            return Ok(Arc::clone(source));
        }
        *state = SlotState::Defaulted;
        drop(state);
        fallback()
    }
}

static GLOBAL: KeySourceSlot = KeySourceSlot::new();

pub(crate) fn resolve(
    fallback: impl FnOnce() -> Result<Arc<dyn KeySource>>,
) -> Result<Arc<dyn KeySource>> {
    GLOBAL.resolve(fallback)
}

fn build(selection: KeySourceSelection) -> Result<Arc<dyn KeySource>> {
    Ok(match selection {
        KeySourceSelection::OperatingSystem => {
            Arc::new(crate::os_key_source::OsKeySource::from_environment())
        }
        KeySourceSelection::KekFile(config) => Arc::new(KekFile::open(config)?),
        #[cfg(unix)]
        KeySourceSelection::ProvidedKey(key) => Arc::new(key),
    })
}

pub fn configure_key_source(selection: KeySourceSelection) -> Result<()> {
    GLOBAL.configure_with(|| build(selection))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixed(u8);

    impl KeySource for Fixed {
        fn load_or_create(&self, _: &str, _: bool) -> Result<zeroize::Zeroizing<[u8; 32]>> {
            Ok(zeroize::Zeroizing::new([self.0; 32]))
        }

        fn forget(&self, _: &str) -> Result<()> {
            Ok(())
        }
    }

    fn key_of(source: &Arc<dyn KeySource>) -> u8 {
        source.load_or_create("account", false).expect("key")[0]
    }

    fn fixed(byte: u8) -> impl FnOnce() -> Result<Arc<dyn KeySource>> {
        move || Ok(Arc::new(Fixed(byte)) as Arc<dyn KeySource>)
    }

    fn fallback() -> Result<Arc<dyn KeySource>> {
        Ok(Arc::new(Fixed(1)))
    }

    #[test]
    fn a_configured_source_is_used_instead_of_the_default() {
        let slot = KeySourceSlot::new();
        slot.configure_with(fixed(9)).expect("configure");
        assert_eq!(key_of(&slot.resolve(fallback).expect("resolve")), 9);
    }

    #[test]
    fn the_source_can_be_configured_only_once() {
        let slot = KeySourceSlot::new();
        slot.configure_with(fixed(9)).expect("configure");
        assert!(slot.configure_with(fixed(5)).is_err());
        assert_eq!(key_of(&slot.resolve(fallback).expect("resolve")), 9);
    }

    #[test]
    fn the_source_cannot_be_configured_after_the_default_was_used() {
        let slot = KeySourceSlot::new();
        assert_eq!(key_of(&slot.resolve(fallback).expect("resolve")), 1);
        assert!(slot.configure_with(fixed(9)).is_err());
        assert_eq!(key_of(&slot.resolve(fallback).expect("resolve")), 1);
    }

    #[test]
    fn a_refused_configuration_never_builds_its_source() {
        for prepare in [true, false] {
            let slot = KeySourceSlot::new();
            if prepare {
                slot.configure_with(fixed(9)).expect("configure");
            } else {
                slot.resolve(fallback).expect("resolve");
            }
            let built = std::cell::Cell::new(false);
            let refused = slot.configure_with(|| {
                built.set(true);
                fallback()
            });
            assert!(refused.is_err());
            assert!(!built.get());
        }
    }

    #[test]
    fn a_failing_build_leaves_the_slot_unconfigured() {
        let slot = KeySourceSlot::new();
        assert!(
            slot.configure_with(|| anyhow::bail!("simulated build failure"))
                .is_err()
        );
        slot.configure_with(fixed(9))
            .expect("configure after a failed build");
        assert_eq!(key_of(&slot.resolve(fallback).expect("resolve")), 9);
    }
}
