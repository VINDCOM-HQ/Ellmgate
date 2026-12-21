use super::MachineSample;

pub(crate) const DEFAULT_BUFFER_PERCENT: u8 = 25;
pub(crate) const SUBAGENT_MEMORY: u64 = 512 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Capacity {
    pub subagents: u16,
    pub heavy_shell: u16,
}

fn kept_percent(buffer_percent: u8) -> u64 {
    100 - u64::from(buffer_percent.min(100))
}

fn by_cores(sample: &MachineSample, buffer_percent: u8) -> u64 {
    u64::from(sample.cores) * kept_percent(buffer_percent) / 100
}

fn by_memory(sample: &MachineSample, buffer_percent: u8) -> u64 {
    let reserve = sample.total_memory / 100 * u64::from(buffer_percent.min(100));
    sample.free_memory.saturating_sub(reserve) / SUBAGENT_MEMORY
}

fn by_load(sample: &MachineSample, buffer_percent: u8) -> Option<u64> {
    let load = sample.load_per_core?;
    let kept = kept_percent(buffer_percent) as f32 / 100.0;
    let spare = (kept - load.max(0.0)).max(0.0) * f32::from(sample.cores);
    Some(spare.floor() as u64)
}

fn at_least_one(count: u64) -> u16 {
    u16::try_from(count).unwrap_or(u16::MAX).max(1)
}

pub(crate) fn capacity(sample: &MachineSample, buffer_percent: u8) -> Capacity {
    let cores = by_cores(sample, buffer_percent);
    let subagents = [
        Some(cores),
        Some(by_memory(sample, buffer_percent)),
        by_load(sample, buffer_percent),
    ]
    .into_iter()
    .flatten()
    .min()
    .unwrap_or(1);
    let heavy_shell = u64::from(sample.cores) * kept_percent(buffer_percent) / 200;
    Capacity {
        subagents: at_least_one(subagents),
        heavy_shell: at_least_one(heavy_shell),
    }
}
