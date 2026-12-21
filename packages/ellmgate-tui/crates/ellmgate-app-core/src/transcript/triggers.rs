use std::collections::{HashMap, HashSet};

use ellmgate_engine_api::harness::HarnessTriggerRanEvent;

use crate::harness::trigger::TriggerNote;

const NOTES_PER_MESSAGE: usize = 24;
const LIVE_LIMIT: usize = 200;

#[derive(Debug, Clone)]
pub(super) struct PlacedRun {
    pub(super) anchor: Option<String>,
    pub(super) ran: HarnessTriggerRanEvent,
}

#[derive(Default)]
pub(super) struct TriggerBook {
    listed: Vec<PlacedRun>,
    live: Vec<PlacedRun>,
    notes: HashMap<String, Vec<TriggerNote>>,
}

fn first_of_each(runs: Vec<PlacedRun>) -> Vec<PlacedRun> {
    runs.into_iter()
        .fold(Vec::new(), |mut kept: Vec<PlacedRun>, run| {
            if !kept
                .iter()
                .any(|seen| seen.ran.result_id == run.ran.result_id)
            {
                kept.push(run);
            }
            kept
        })
}

impl TriggerBook {
    pub(super) fn add_live(&mut self, placed: PlacedRun, open: &str) {
        if self
            .live
            .iter()
            .any(|live| live.ran.result_id == placed.ran.result_id)
        {
            return;
        }
        let skip = (self.live.len() + 1).saturating_sub(LIVE_LIMIT);
        self.live = self
            .live
            .iter()
            .skip(skip)
            .cloned()
            .chain(std::iter::once(placed))
            .collect();
        self.rebuild(open);
    }

    pub(super) fn load_history(&mut self, listed: Vec<PlacedRun>, open: &str) {
        self.listed = first_of_each(listed);
        self.rebuild(open);
    }

    pub(super) fn live(&self) -> &[PlacedRun] {
        &self.live
    }

    pub(super) fn carry_live(&mut self, live: Vec<PlacedRun>, open: &str) {
        self.live = first_of_each(live);
        self.rebuild(open);
    }

    pub(super) fn notes(&self, message_id: &str) -> &[TriggerNote] {
        self.notes.get(message_id).map(Vec::as_slice).unwrap_or(&[])
    }

    fn live_anchor(&self, result_id: &str) -> Option<&str> {
        self.live
            .iter()
            .find(|live| live.ran.result_id == result_id)
            .and_then(|live| live.anchor.as_deref())
    }

    fn shown(&self) -> Vec<(&str, &HarnessTriggerRanEvent)> {
        let listed_ids: HashSet<&str> = self
            .listed
            .iter()
            .map(|listed| listed.ran.result_id.as_str())
            .collect();
        let listed = self.listed.iter().filter_map(|listed| {
            let anchor = listed
                .anchor
                .as_deref()
                .or_else(|| self.live_anchor(&listed.ran.result_id))?;
            Some((anchor, &listed.ran))
        });
        let live_only = self
            .live
            .iter()
            .filter(|live| !listed_ids.contains(live.ran.result_id.as_str()))
            .filter_map(|live| Some((live.anchor.as_deref()?, &live.ran)));
        listed.chain(live_only).collect()
    }

    fn rebuild(&mut self, open: &str) {
        let grouped = self.shown().into_iter().fold(
            HashMap::<String, Vec<TriggerNote>>::new(),
            |mut notes, (anchor, ran)| {
                notes
                    .entry(anchor.to_string())
                    .or_default()
                    .push(TriggerNote::from_event(ran, ran.session_id != open));
                notes
            },
        );
        self.notes = grouped
            .into_iter()
            .map(|(anchor, notes)| {
                let skip = notes.len().saturating_sub(NOTES_PER_MESSAGE);
                (anchor, notes.into_iter().skip(skip).collect())
            })
            .collect();
    }
}
