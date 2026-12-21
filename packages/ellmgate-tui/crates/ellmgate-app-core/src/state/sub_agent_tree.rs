use ellmgate_engine_api::sub_agent::SubAgentRun;

use crate::harness::sub_agents::{self, SubAgentRow};

use super::*;

const REFRESH_TICKS: u8 = 2;
pub const TREE_TITLE: &str = "sub-agents · Enter opens";

impl AppState {
    fn open_root(&self) -> Option<&str> {
        self.transcript
            .as_ref()
            .map(|transcript| transcript.session_id.as_str())
    }

    fn tree_is_current(&self) -> bool {
        self.open_root().is_some() && self.harness.tree_root.as_deref() == self.open_root()
    }

    fn in_tree(&self, session_id: &str) -> bool {
        self.open_root() == Some(session_id)
            || (self.tree_is_current()
                && self
                    .harness
                    .tree
                    .iter()
                    .any(|run| run.session_id == session_id))
    }

    pub(crate) fn rooted_here(&self, session_id: &str, root: Option<&str>) -> bool {
        self.in_tree(session_id) || (root.is_some() && root == self.open_root())
    }

    pub(crate) fn tree_opened(&mut self, session_id: &str) {
        if self.harness.tree_root.as_deref() != Some(session_id) {
            self.harness.tree.clear();
            self.harness.tree_root = Some(session_id.to_string());
        }
        self.harness.tree_due = Some(1);
    }

    fn schedule_tree_refresh(&mut self) {
        if self.harness.tree_due.is_none() {
            self.harness.tree_due = Some(REFRESH_TICKS);
        }
    }

    fn tree_event_matters(&self, event: &EngineEvent) -> bool {
        match event {
            EngineEvent::SessionOpened(opened) => opened
                .session
                .parent_id
                .as_deref()
                .is_some_and(|parent| self.in_tree(parent)),
            EngineEvent::SessionActivityChanged(changed) => {
                self.in_tree(changed.activity.session_id())
            }
            EngineEvent::SessionTurnFinished(finished) => self.in_tree(&finished.session_id),
            EngineEvent::ApprovalRequested(requested) => self.rooted_here(
                &requested.approval.session_id,
                requested.approval.root_session_id.as_deref(),
            ),
            EngineEvent::QuestionRequested(requested) => self.rooted_here(
                &requested.question.session_id,
                requested.question.root_session_id.as_deref(),
            ),
            EngineEvent::ApprovalResolved(_)
            | EngineEvent::QuestionAnswered(_)
            | EngineEvent::QuestionDismissed(_) => {
                self.tree_is_current() && !self.harness.tree.is_empty()
            }
            EngineEvent::HarnessTriggerRan(ran) => {
                self.rooted_here(&ran.session_id, ran.root_session_id.as_deref())
            }
            EngineEvent::ImprovementProgress(progress) => self.in_tree(&progress.session_id),
            _ => false,
        }
    }

    pub(crate) fn note_tree_event(&mut self, event: &EngineEvent) {
        if self.tree_event_matters(event) {
            self.schedule_tree_refresh();
        }
    }

    pub(crate) fn due_tree_refresh(&mut self) -> Option<Effect> {
        let due = self.harness.tree_due?;
        if due > 1 {
            self.harness.tree_due = Some(due - 1);
            return None;
        }
        self.harness.tree_due = None;
        let session_id = self.open_root()?.to_string();
        Some(Effect::Harness(HarnessEffect::LoadSubAgents { session_id }))
    }

    pub(crate) fn sub_agents_loaded(&mut self, session_id: String, runs: Vec<SubAgentRun>) {
        if self.open_root() != Some(session_id.as_str()) {
            return;
        }
        self.harness.tree_root = Some(session_id);
        self.harness.tree = runs;
        self.refresh_tree_picker();
    }

    pub fn sub_agent_rows(&self) -> Vec<SubAgentRow> {
        match self.harness.tree_root.as_deref() {
            Some(root) if self.tree_is_current() => sub_agents::rows(root, &self.harness.tree),
            _ => Vec::new(),
        }
    }

    pub fn sub_agents_waiting(&self) -> usize {
        if self.tree_is_current() {
            sub_agents::waiting_count(&self.harness.tree)
        } else {
            0
        }
    }

    fn tree_picker(&self) -> PickerState {
        let items = self
            .sub_agent_rows()
            .into_iter()
            .map(|row| PickerItem::new(row.session_id.clone(), row.label(), row.detail()))
            .collect();
        PickerState::new(TREE_TITLE, items)
    }

    fn refresh_tree_picker(&mut self) {
        let (selected, query) = match self.overlay.as_ref() {
            Some(Overlay::Tasks(picker)) if picker.title == TREE_TITLE => {
                (picker.selected_id(), picker.query.clone())
            }
            _ => return,
        };
        let mut picker = self.tree_picker();
        if let Some(id) = selected {
            picker.restore(query, &id);
        }
        self.overlay = Some(Overlay::Tasks(picker));
    }

    pub(crate) fn open_tree_picker(&mut self) -> Option<Option<Effect>> {
        if self.sub_agent_rows().is_empty() {
            return None;
        }
        self.task_stats_epoch += 1;
        self.overlay = Some(Overlay::Tasks(self.tree_picker()));
        let session_id = self.open_root()?.to_string();
        Some(Some(Effect::Harness(HarnessEffect::LoadSubAgents {
            session_id,
        })))
    }
}
