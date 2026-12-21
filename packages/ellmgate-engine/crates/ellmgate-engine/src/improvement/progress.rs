use ellmgate_engine_api::improvement::{
    HarnessLesson, ImprovementPhase, ImprovementProbeStatus as ProbeStatus,
    ImprovementProgressEvent, ProbeProgress,
};
use serde_json::Value;

use crate::event_kind::EventKind;

#[derive(Clone, Debug)]
pub(crate) struct Board {
    directory: String,
    session_id: String,
    loop_id: String,
    ceiling_usd: f64,
    probes: Vec<ProbeProgress>,
    pending_lesson: Option<HarnessLesson>,
}

impl Board {
    pub(crate) fn new(directory: &str, session_id: &str, loop_id: &str, ceiling_usd: f64) -> Self {
        Self {
            directory: directory.to_string(),
            session_id: session_id.to_string(),
            loop_id: loop_id.to_string(),
            ceiling_usd,
            probes: Vec::new(),
            pending_lesson: None,
        }
    }

    pub(crate) fn probe(
        &mut self,
        index: u8,
        session_id: &str,
        status: ProbeStatus,
        cost_usd: f64,
    ) {
        let entry = ProbeProgress {
            index: u32::from(index),
            session_id: session_id.to_string(),
            status,
            cost_usd,
        };
        match self
            .probes
            .iter_mut()
            .find(|probe| probe.index == u32::from(index))
        {
            Some(found) => *found = entry,
            None => self.probes.push(entry),
        }
    }

    pub(crate) fn pending(&mut self, lesson: HarnessLesson) {
        self.pending_lesson = Some(lesson);
    }

    pub(crate) fn event(&self, phase: ImprovementPhase, cost_usd: f64) -> ImprovementProgressEvent {
        ImprovementProgressEvent {
            session_id: self.session_id.clone(),
            loop_id: self.loop_id.clone(),
            phase,
            probes: self.probes.clone(),
            cost_usd,
            ceiling_usd: self.ceiling_usd,
            pending_lesson: self.pending_lesson.clone(),
        }
    }

    pub(crate) fn publish(&self, phase: ImprovementPhase, cost_usd: f64) {
        let payload = serde_json::to_value(self.event(phase, cost_usd)).unwrap_or(Value::Null);
        crate::event_hub::publish(&self.directory, EventKind::ImprovementProgress, payload);
    }
}

pub(crate) fn from_properties(properties: &Value) -> Option<ImprovementProgressEvent> {
    serde_json::from_value(properties.clone()).ok()
}

#[cfg(test)]
#[path = "progress_tests.rs"]
mod tests;
