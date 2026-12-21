use ellmgate_engine_config::{CheckScript, Trigger};
use tokio_util::sync::CancellationToken;

use crate::AppState;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ending {
    Continuing,
    ModelFinished,
    PolicyOrHalt,
}

impl Ending {
    pub(crate) const fn of_step(last_step: bool, halted: bool) -> Self {
        match (last_step, halted) {
            (false, _) => Self::Continuing,
            (true, true) => Self::PolicyOrHalt,
            (true, false) => Self::ModelFinished,
        }
    }
}

pub(crate) struct StepScope<'a> {
    pub(crate) state: &'a AppState,
    pub(crate) directory: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) agent: &'a str,
    pub(crate) worktree: &'a str,
    pub(crate) cwd: &'a str,
    pub(crate) assistant_id: &'a str,
    pub(crate) call_ids: &'a [String],
    pub(crate) files_changed: bool,
    pub(crate) ending: Ending,
    pub(crate) abort: &'a CancellationToken,
    pub(crate) offered: &'a crate::prompt::unoffered_tools::OfferedTools,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StepVerdict {
    Proceed,
    ContinueTurn,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct TriggerSet {
    pub(crate) triggers: Vec<Trigger>,
    pub(crate) scripts: Vec<CheckScript>,
    pub(crate) refused_scripts: Vec<String>,
    pub(crate) max_retries: Option<u32>,
    pub(crate) version: u64,
}

#[cfg(test)]
#[path = "step_tests.rs"]
mod tests;
