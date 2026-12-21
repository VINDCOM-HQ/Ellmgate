use super::budget::SUBAGENT_MEMORY;
use super::overrides::{Adjustable, install, machine};
use super::*;

const GIB: u64 = 1024 * 1024 * 1024;

fn sample(cores: u16, total_gib: u64, free_gib: u64, load: Option<f32>) -> MachineSample {
    MachineSample {
        cores,
        total_memory: total_gib * GIB,
        free_memory: free_gib * GIB,
        load_per_core: load,
    }
}

#[test]
fn the_buffer_keeps_a_quarter_of_the_cores_free() {
    let found = capacity(&sample(8, 64, 64, None), DEFAULT_BUFFER_PERCENT);
    assert_eq!(found.subagents, 6);
    assert_eq!(found.heavy_shell, 3);
}

#[test]
fn a_bigger_buffer_leaves_fewer_places() {
    let roomy = capacity(&sample(16, 64, 64, None), 25);
    let tight = capacity(&sample(16, 64, 64, None), 50);
    assert_eq!(roomy.subagents, 12);
    assert_eq!(tight.subagents, 8);
    assert_eq!(tight.heavy_shell, 4);
}

#[test]
fn free_memory_after_the_buffer_bounds_the_sub_agents() {
    let total = 16;
    let free = 4 + 2;
    let found = capacity(&sample(32, total, free, None), 25);
    let usable = free * GIB - total * GIB / 4;
    assert_eq!(u64::from(found.subagents), usable / SUBAGENT_MEMORY);
}

#[test]
fn low_memory_still_runs_one_at_a_time() {
    let found = capacity(&sample(16, 16, 1, None), 25);
    assert_eq!(found.subagents, 1);
}

#[test]
fn a_busy_machine_gives_fewer_places() {
    let idle = capacity(&sample(8, 64, 64, Some(0.0)), 25);
    let busy = capacity(&sample(8, 64, 64, Some(0.5)), 25);
    let saturated = capacity(&sample(8, 64, 64, Some(1.5)), 25);
    assert_eq!(idle.subagents, 6);
    assert_eq!(busy.subagents, 2);
    assert_eq!(saturated.subagents, 1);
}

#[test]
fn a_single_core_still_runs_one_of_each() {
    let found = capacity(&sample(1, 2, 2, None), 25);
    assert_eq!(found.subagents, 1);
    assert_eq!(found.heavy_shell, 1);
}

#[test]
fn heavy_shell_follows_the_cores_formula() {
    for (cores, expected) in [(2, 1), (4, 1), (6, 2), (8, 3), (12, 4), (32, 12)] {
        let found = capacity(&sample(cores, 64, 64, None), 25);
        assert_eq!(found.heavy_shell, expected, "{cores} cores");
    }
}

#[test]
fn a_full_buffer_never_reaches_zero() {
    let found = capacity(&sample(8, 64, 64, None), 100);
    assert_eq!(found.subagents, 1);
    assert_eq!(found.heavy_shell, 1);
}

#[test]
fn the_live_capacity_reads_the_installed_probe() {
    let probe = Adjustable::new(machine(4, 64));
    let _guard = install("budget-live-key", probe.clone());
    assert_eq!(capacity_now("budget-live-key", 25).subagents, 3);
    probe.set(machine(16, 64));
    assert_eq!(capacity_now("budget-live-key", 25).subagents, 12);
}

#[test]
fn the_system_probe_reports_this_machine() {
    let found = probe::system().sample();
    assert!(found.cores >= 1);
    assert!(found.total_memory >= found.free_memory);
    assert!(found.total_memory > 0);
    assert!(found.load_per_core.is_none_or(|load| load >= 0.0));
}
