use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use super::{MachineProbe, MachineSample};

const GIB: u64 = 1024 * 1024 * 1024;

pub(crate) struct Ample;

impl MachineProbe for Ample {
    fn sample(&self) -> MachineSample {
        MachineSample {
            cores: 64,
            total_memory: 256 * GIB,
            free_memory: 256 * GIB,
            load_per_core: None,
        }
    }
}

pub(crate) struct Adjustable {
    sample: Mutex<MachineSample>,
}

impl Adjustable {
    pub(crate) fn new(sample: MachineSample) -> Arc<Self> {
        Arc::new(Self {
            sample: Mutex::new(sample),
        })
    }

    pub(crate) fn set(&self, sample: MachineSample) {
        *self.sample.lock().unwrap_or_else(PoisonError::into_inner) = sample;
    }
}

impl MachineProbe for Adjustable {
    fn sample(&self) -> MachineSample {
        *self.sample.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub(crate) fn machine(cores: u16, free_gib: u64) -> MachineSample {
    MachineSample {
        cores,
        total_memory: 64 * GIB,
        free_memory: free_gib * GIB,
        load_per_core: None,
    }
}

type Probes = HashMap<String, Arc<dyn MachineProbe>>;

static PROBES: OnceLock<Mutex<Probes>> = OnceLock::new();

fn probes() -> MutexGuard<'static, Probes> {
    PROBES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn find(key: &str) -> Option<Arc<dyn MachineProbe>> {
    probes().get(key).cloned()
}

pub(crate) struct ProbeGuard {
    key: String,
}

impl Drop for ProbeGuard {
    fn drop(&mut self) {
        probes().remove(&self.key);
    }
}

pub(crate) fn install(key: &str, probe: Arc<dyn MachineProbe>) -> ProbeGuard {
    probes().insert(key.to_string(), probe);
    ProbeGuard {
        key: key.to_string(),
    }
}
