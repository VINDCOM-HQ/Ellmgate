use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use super::{MachineProbe, MachineSample};

const FRESH_FOR: Duration = Duration::from_secs(1);

struct SystemProbe {
    system: Mutex<(sysinfo::System, Option<(Instant, MachineSample)>)>,
}

fn cores() -> u16 {
    std::thread::available_parallelism()
        .map(|count| u16::try_from(count.get()).unwrap_or(u16::MAX))
        .unwrap_or(1)
}

fn load_per_core(cores: u16) -> Option<f32> {
    if cfg!(windows) {
        return None;
    }
    let one_minute = sysinfo::System::load_average().one as f32;
    Some(one_minute / f32::from(cores.max(1)))
}

fn measured(system: &mut sysinfo::System) -> MachineSample {
    system.refresh_memory();
    let cores = cores();
    MachineSample {
        cores,
        total_memory: system.total_memory(),
        free_memory: system.available_memory(),
        load_per_core: load_per_core(cores),
    }
}

impl MachineProbe for SystemProbe {
    fn sample(&self) -> MachineSample {
        let mut guard = self.system.lock().unwrap_or_else(PoisonError::into_inner);
        let (system, last) = &mut *guard;
        if let Some((taken, sample)) = last
            && taken.elapsed() < FRESH_FOR
        {
            return *sample;
        }
        let sample = measured(system);
        *last = Some((Instant::now(), sample));
        sample
    }
}

static SYSTEM: OnceLock<Arc<SystemProbe>> = OnceLock::new();

pub(crate) fn system() -> Arc<dyn MachineProbe> {
    SYSTEM
        .get_or_init(|| {
            Arc::new(SystemProbe {
                system: Mutex::new((sysinfo::System::new(), None)),
            })
        })
        .clone()
}
