use std::io::Read;

use anyhow::{Context, Result};

use crate::{MAGIC, SecureStore, decrypt, open_regular_file};

const MAX_PROBED_RECORDS: usize = 16;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct ProbeOutcome {
    pub(crate) opened: usize,
    pub(crate) refused: usize,
}

impl ProbeOutcome {
    pub(crate) fn key_rejected(self) -> bool {
        self.refused > 0 && self.opened == 0
    }

    fn done(self) -> bool {
        self.opened > 0 || self.opened + self.refused >= MAX_PROBED_RECORDS
    }
}

impl SecureStore {
    pub(crate) fn probe_existing_data(&self) -> ProbeOutcome {
        let Ok(keys) = self.list_all() else {
            return ProbeOutcome::default();
        };
        keys.iter().fold(ProbeOutcome::default(), |outcome, key| {
            if outcome.done() {
                return outcome;
            }
            match self.authenticates(key) {
                Some(true) => ProbeOutcome {
                    opened: outcome.opened + 1,
                    ..outcome
                },
                Some(false) => ProbeOutcome {
                    refused: outcome.refused + 1,
                    ..outcome
                },
                None => outcome,
            }
        })
    }

    fn authenticates(&self, key: &[String]) -> Option<bool> {
        let parts = key.iter().map(String::as_str).collect::<Vec<_>>();
        let envelope = self.read_envelope(&parts).ok().flatten()?;
        let aad = self.aad(&parts).ok()?;
        Some(decrypt(&self.key, &aad, &envelope).is_ok())
    }

    fn read_envelope(&self, key: &[&str]) -> Result<Option<Vec<u8>>> {
        let Some(mut file) = open_regular_file(&self.path(key)?)? else {
            return Ok(None);
        };
        let mut envelope = Vec::new();
        file.read_to_end(&mut envelope)
            .context("could not read encrypted local storage data")?;
        Ok(envelope.starts_with(MAGIC).then_some(envelope))
    }
}

#[cfg(test)]
mod tests {
    use crate::{Binding, SecureStore};

    fn store(name: &str, key: [u8; 32]) -> SecureStore {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-recovery-probe-{name}-{}",
            std::process::id()
        ));
        SecureStore::open_with_key(
            root,
            Binding::local(String::from("probe-user")).expect("binding"),
            key,
        )
        .expect("store")
    }

    #[test]
    fn one_readable_record_proves_the_key_even_beside_a_corrupt_one() {
        let writer = store("mixed", [3; 32]);
        writer.write_json(&["a"], &1).expect("write a");
        writer.write_json(&["b"], &2).expect("write b");
        let corrupt = writer.root().join("a.json");
        let mut raw = std::fs::read(&corrupt).expect("read");
        let last = raw.len() - 1;
        raw[last] ^= 0x01;
        std::fs::write(&corrupt, raw).expect("corrupt");
        let outcome = writer.probe_existing_data();
        assert!(!outcome.key_rejected(), "{outcome:?}");
        let wrong = store("mixed", [4; 32]);
        assert!(wrong.probe_existing_data().key_rejected());
        let _ = std::fs::remove_dir_all(writer.root());
    }

    #[test]
    fn an_empty_store_is_never_reported_as_rejected() {
        let empty = store("empty", [5; 32]);
        assert_eq!(empty.probe_existing_data().refused, 0);
        assert!(!empty.probe_existing_data().key_rejected());
        let _ = std::fs::remove_dir_all(empty.root());
    }
}
