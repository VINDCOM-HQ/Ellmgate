use std::time::{Duration, Instant};

pub(crate) struct PhaseClock {
    stage: &'static str,
    session_id: String,
    slow_after: Duration,
    started: Instant,
    last: Instant,
}

impl PhaseClock {
    pub(crate) fn start(stage: &'static str, session_id: &str) -> Self {
        Self::start_with_threshold(stage, session_id, Duration::from_secs(2))
    }

    pub(crate) fn start_with_threshold(
        stage: &'static str,
        session_id: &str,
        slow_after: Duration,
    ) -> Self {
        let now = Instant::now();
        Self {
            stage,
            session_id: session_id.to_string(),
            slow_after,
            started: now,
            last: now,
        }
    }

    pub(crate) fn mark(&mut self, phase: &'static str) {
        let now = Instant::now();
        let phase_elapsed = now.duration_since(self.last);
        let phase_ms = phase_elapsed.as_millis() as u64;
        let total_ms = now.duration_since(self.started).as_millis() as u64;
        self.last = now;
        if phase_elapsed >= self.slow_after {
            tracing::warn!(
                event = "turn_timing",
                stage = self.stage,
                session_id = self.session_id.as_str(),
                phase,
                phase_ms,
                total_ms,
                "a turn phase was slow"
            );
        } else {
            tracing::debug!(
                event = "turn_timing",
                stage = self.stage,
                session_id = self.session_id.as_str(),
                phase,
                phase_ms,
                total_ms,
                "a turn phase finished"
            );
        }
    }
}

#[cfg(test)]
#[path = "turn_timing_tests.rs"]
mod tests;
