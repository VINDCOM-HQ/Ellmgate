use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

const RECHECK: Duration = Duration::from_millis(25);

pub(crate) struct HeavyGate {
    running: Mutex<usize>,
    freed: Condvar,
}

pub(crate) struct HeavyPermit<'a> {
    gate: &'a HeavyGate,
}

impl HeavyGate {
    pub(crate) const fn new() -> Self {
        Self {
            running: Mutex::new(0),
            freed: Condvar::new(),
        }
    }

    fn counted(&self) -> MutexGuard<'_, usize> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn acquire(
        &self,
        limit: &dyn Fn() -> usize,
        stopped: &dyn Fn() -> bool,
    ) -> Option<HeavyPermit<'_>> {
        let mut running = self.counted();
        loop {
            if stopped() {
                return None;
            }
            if *running < limit().max(1) {
                *running += 1;
                return Some(HeavyPermit { gate: self });
            }
            running = self
                .freed
                .wait_timeout(running, RECHECK)
                .map(|(guard, _)| guard)
                .unwrap_or_else(|poisoned| poisoned.into_inner().0);
        }
    }

    #[cfg(test)]
    pub(crate) fn running(&self) -> usize {
        *self.counted()
    }
}

impl Drop for HeavyPermit<'_> {
    fn drop(&mut self) {
        let mut running = self.gate.counted();
        *running = running.saturating_sub(1);
        drop(running);
        self.gate.freed.notify_all();
    }
}

static GATE: HeavyGate = HeavyGate::new();

pub(crate) fn machine_gate() -> &'static HeavyGate {
    &GATE
}

pub(crate) struct HeavyCall<'a> {
    pub command: &'a str,
    pub shell: &'a str,
    pub cwd: &'a str,
    pub session_id: Option<&'a str>,
    pub cancel: Option<&'a tokio_util::sync::CancellationToken>,
}

pub(crate) struct Stopped;

fn classed_heavy(call: &HeavyCall<'_>) -> bool {
    use crate::capability::classes::ExecClass;
    let session = call.session_id.unwrap_or_default();
    let surroundings = crate::capability::surroundings::Live::new(session, call.cwd);
    let analysis = crate::capability::analyse_in(
        call.command,
        crate::capability::Dialect::of_shell(call.shell),
        &surroundings,
    );
    analysis.has_class(ExecClass::ProjectRunner) || analysis.has_class(ExecClass::PackageManager)
}

pub(crate) fn heavy(call: &HeavyCall<'_>) -> bool {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| classed_heavy(call))).unwrap_or(true)
}

fn stopped(call: &HeavyCall<'_>) -> bool {
    call.cancel.is_some_and(|token| token.is_cancelled())
        || call.session_id.is_some_and(crate::abort::turn_stopped)
}

pub(crate) fn place_for(call: &HeavyCall<'_>) -> Result<Option<HeavyPermit<'static>>, Stopped> {
    if !heavy(call) {
        return Ok(None);
    }
    machine_gate()
        .acquire(&crate::delegation::limits::heavy_shell_now, &|| {
            stopped(call)
        })
        .map(Some)
        .ok_or(Stopped)
}

#[cfg(test)]
#[path = "heavy_shell_tests.rs"]
mod tests;
