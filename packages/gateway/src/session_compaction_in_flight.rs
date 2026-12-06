use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use uuid::Uuid;

static IN_FLIGHT: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn in_flight() -> MutexGuard<'static, HashSet<Uuid>> {
    IN_FLIGHT.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug)]
pub struct CompactionInFlight {
    session_id: Uuid,
}

impl CompactionInFlight {
    pub fn claim(session_id: Uuid) -> Option<Self> {
        let claimed = in_flight().insert(session_id);
        claimed.then(|| Self { session_id })
    }
}

impl Drop for CompactionInFlight {
    fn drop(&mut self) {
        in_flight().remove(&self.session_id);
    }
}
