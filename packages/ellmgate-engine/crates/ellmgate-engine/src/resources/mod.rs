use std::sync::Arc;

mod budget;
pub(crate) mod heavy_shell;
mod probe;

pub(crate) use budget::{Capacity, DEFAULT_BUFFER_PERCENT, capacity};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MachineSample {
    pub cores: u16,
    pub total_memory: u64,
    pub free_memory: u64,
    pub load_per_core: Option<f32>,
}

pub(crate) trait MachineProbe: Send + Sync {
    fn sample(&self) -> MachineSample;
}

#[cfg(not(test))]
fn default_probe() -> Arc<dyn MachineProbe> {
    probe::system()
}

#[cfg(test)]
fn default_probe() -> Arc<dyn MachineProbe> {
    Arc::new(overrides::Ample)
}

#[cfg(not(test))]
fn probe_for(_key: &str) -> Arc<dyn MachineProbe> {
    default_probe()
}

#[cfg(test)]
fn probe_for(key: &str) -> Arc<dyn MachineProbe> {
    overrides::find(key).unwrap_or_else(default_probe)
}

pub(crate) fn capacity_now(key: &str, buffer_percent: u8) -> Capacity {
    capacity(&probe_for(key).sample(), buffer_percent)
}

#[cfg(test)]
pub(crate) mod overrides;

#[cfg(test)]
#[path = "budget_tests.rs"]
mod budget_tests;
