use crate::harness::cost::CostSummary;

use super::*;

pub const NO_COST_YET: &str = "No cost is recorded for this session yet.";

impl AppState {
    pub fn session_cost(&self) -> Option<CostSummary> {
        let open = self.transcript.as_ref()?.session_id.as_str();
        self.sessions
            .iter()
            .find(|session| session.id == open)?
            .usage
            .as_ref()
            .map(CostSummary::of)
    }

    pub fn session_cost_total(&self) -> Option<f64> {
        self.session_cost()
            .map(|summary| summary.total)
            .or_else(|| self.transcript.as_ref().map(Transcript::total_cost))
    }

    pub(crate) fn open_cost_details(&mut self) {
        let lines = match self.session_cost() {
            Some(summary) => summary.detail_lines(),
            None => match self.transcript.as_ref() {
                Some(transcript) => vec![format!(
                    "This session      {}",
                    crate::harness::cost::usd(transcript.total_cost())
                )],
                None => {
                    self.toast(NO_COST_YET);
                    return;
                }
            },
        };
        self.overlay = Some(Overlay::Info {
            title: String::from("cost"),
            lines,
        });
    }
}
