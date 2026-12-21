use ellmgate_client::ListedTriggerResult;
use ellmgate_engine_api::harness::HarnessTriggerRanEvent;
use ellmgate_engine_api::sub_agent::SubAgentRun;

use super::*;

pub const IMPROVEMENT_UNAVAILABLE_NOTICE: &str = "Improve is not available for this agent here: your organisation has not turned it on for it, or a loop is already running. Your task is back in the message box.";
const IMPROVEMENT_FAILED_NOTICE: &str =
    "The improvement loop could not start. Check your connection and try again.";

pub enum HarnessEffect {
    LoadSubAgents {
        session_id: String,
    },
    LoadTriggerResults {
        session_id: String,
    },
    StartImprovement {
        session_id: String,
        text: String,
        model: Option<(String, String)>,
        agent: Option<String>,
        variant: Option<String>,
    },
    KeepLesson {
        lesson_id: String,
    },
    DiscardLesson {
        lesson_id: String,
    },
    DeleteLesson {
        lesson_id: String,
    },
    ClearLessons,
}

pub enum HarnessEvent {
    SubAgents {
        session_id: String,
        runs: Vec<SubAgentRun>,
    },
    TriggerResults {
        session_id: String,
        results: Vec<ListedTriggerResult>,
    },
    ImprovementRefused {
        session_id: String,
        task: String,
        unavailable: bool,
    },
    LessonSettled {
        lesson_id: String,
        kept: bool,
        ok: bool,
    },
    LessonDeleted {
        ok: bool,
    },
    LessonsCleared {
        removed: Option<u64>,
    },
}

impl AppState {
    pub(super) fn apply_harness_event(&mut self, event: HarnessEvent) -> Option<Effect> {
        match event {
            HarnessEvent::SubAgents { session_id, runs } => {
                self.sub_agents_loaded(session_id, runs);
                None
            }
            HarnessEvent::TriggerResults {
                session_id,
                results,
            } => {
                self.trigger_history_loaded(&session_id, results);
                None
            }
            HarnessEvent::ImprovementRefused {
                session_id,
                task,
                unavailable,
            } => {
                let notice = if unavailable {
                    IMPROVEMENT_UNAVAILABLE_NOTICE
                } else {
                    IMPROVEMENT_FAILED_NOTICE
                };
                self.improvement_refused(&session_id, task, notice);
                None
            }
            HarnessEvent::LessonSettled {
                lesson_id,
                kept,
                ok,
            } => {
                self.lesson_settled(lesson_id, kept, ok);
                None
            }
            HarnessEvent::LessonDeleted { ok } => {
                self.toast(if ok {
                    "Lesson deleted."
                } else {
                    "That lesson could not be deleted."
                });
                ok.then_some(Effect::LoadList(ListKind::Lessons))
            }
            HarnessEvent::LessonsCleared { removed } => {
                self.toast(match removed {
                    Some(1) => String::from("Removed 1 lesson."),
                    Some(count) => format!("Removed {count} lessons."),
                    None => String::from("The lessons could not be cleared."),
                });
                None
            }
        }
    }

    pub(crate) fn due_trigger_history(&mut self) -> Option<Effect> {
        if self.loading.is_some() {
            return None;
        }
        let session_id = self.harness.trigger_history_due.take()?;
        let open = self.transcript.as_ref()?.session_id == session_id;
        open.then_some(Effect::Harness(HarnessEffect::LoadTriggerResults {
            session_id,
        }))
    }

    fn trigger_history_loaded(&mut self, session_id: &str, results: Vec<ListedTriggerResult>) {
        if self.loading.is_some() {
            return;
        }
        if let Some(transcript) = self
            .transcript
            .as_mut()
            .filter(|transcript| transcript.session_id == session_id)
        {
            transcript.load_trigger_history(results);
        }
    }

    fn note_trigger_ran(&mut self, ran: &HarnessTriggerRanEvent) {
        if self.loading.is_some()
            || !self.rooted_here(&ran.session_id, ran.root_session_id.as_deref())
        {
            return;
        }
        if let Some(transcript) = &mut self.transcript {
            transcript.add_trigger(ran);
        }
    }

    pub(super) fn note_harness_event(&mut self, event: &EngineEvent) {
        self.note_tree_event(event);
        match event {
            EngineEvent::HarnessTriggerRan(ran) => self.note_trigger_ran(ran),
            EngineEvent::ImprovementProgress(progress) => self.improvement_progress(progress),
            _ => {}
        }
    }
}
