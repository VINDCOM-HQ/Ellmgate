use std::sync::Arc;

use ellmgate_engine_api::improvement::{ImprovementPhase, ImprovementProbeStatus as Shown};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::budget::{self, Ledger};
use super::overlay::{Bounds, Overlay};
use super::probe::{self, ProbePlan, ProbeRun, ProbeStatus};
use super::progress::Board;
use super::roles::{self, Caller, Role};
use super::scratch::{LoopFolder, ScratchCopy, Source};
use super::select::{DiffStat, Outcome};
use super::turn::{Answer, RootTurn};
use super::view::View;
use crate::AppState;
use crate::harness_audit::{self, CandidateUsage, HarnessAction};
use crate::tree_capture::ScratchChange;

const HARD_TASK_STEPS: u32 = 25;
const LENGTH_FINISH: &str = "length";
const MAX_SCANNED_SESSIONS: usize = 64;
pub(crate) const SCRATCH_UNREADABLE: &str = "scratch_unreadable";

pub(crate) struct Attempt {
    pub index: u8,
    pub overlay: Option<Overlay>,
    pub run: ProbeRun,
    pub changes: Vec<ScratchChange>,
    pub unreadable: bool,
    pub cost: f64,
    pub external: bool,
}

impl Attempt {
    fn overlay_texts(&self) -> Vec<String> {
        let Some(overlay) = &self.overlay else {
            return Vec::new();
        };
        overlay
            .working_rules
            .iter()
            .chain(overlay.delegation_plan.iter())
            .chain(overlay.tool_guidance.values())
            .cloned()
            .collect()
    }

    pub(crate) fn outcome(&self) -> Outcome {
        Outcome {
            stat: DiffStat::of(&self.changes),
            checks: self.run.checks,
            summary: super::select::scrubbed(&self.run.summary, &self.overlay_texts()),
        }
    }

    pub(crate) fn usable(&self) -> bool {
        self.run.status == ProbeStatus::Finished && !self.unreadable
    }
}

pub(crate) struct Loop<'a> {
    pub state: &'a AppState,
    pub directory: &'a str,
    pub turn: &'a RootTurn,
    pub place: (&'a str, &'a str),
    pub view: &'a View,
    pub loop_id: String,
    pub ledger_session: String,
    pub stop: CancellationToken,
    pub budget: Ledger,
    pub role_stop: CancellationToken,
    pub board: std::sync::Mutex<Board>,
}

pub(crate) fn hard_task(base: &ProbeRun) -> bool {
    base.steps >= HARD_TASK_STEPS || base.checks.failed > 0 || base.finish == LENGTH_FINISH
}

impl Loop<'_> {
    pub(crate) fn bounds(&self) -> Bounds {
        Bounds {
            skills: self.view.skills.clone(),
            tools: self.view.tool_set.clone(),
            max_steps: self.view.max_steps,
        }
    }

    fn caller(&self) -> Caller<'_> {
        Caller {
            state: self.state,
            directory: self.directory,
            ledger: &self.ledger_session,
            agent: &self.turn.agent,
            model: &self.turn.model,
            abort: &self.stop,
            budget: &self.role_stop,
        }
    }

    pub(crate) fn stopped(&self) -> bool {
        self.stop.is_cancelled() || crate::abort::turn_stopped(&self.turn.session_id)
    }

    pub(crate) fn publish(&self, phase: ImprovementPhase) {
        let cost = self.budget.settled();
        if let Ok(board) = self.board.lock() {
            board.publish(phase, cost);
        }
    }

    fn show(&self, index: u8, session_id: &str, status: Shown, cost: f64) {
        if let Ok(mut board) = self.board.lock() {
            board.probe(index, session_id, status, cost);
        }
    }

    pub(crate) async fn role(&self, role: Role, input: &str) -> Option<String> {
        if self.stopped() || self.budget.settled() >= self.budget.ceiling() {
            return None;
        }
        let outcome = roles::call(&self.caller(), role, input).await;
        self.budget.add_role(outcome.reply.cost_usd);
        match outcome.error {
            None => Some(outcome.reply.text),
            Some(error) => {
                tracing::warn!(%error, "an improvement role call did not complete");
                None
            }
        }
    }

    fn shown_status(run: &ProbeRun, stopped_by_ceiling: bool) -> Shown {
        match run.status {
            _ if stopped_by_ceiling => Shown::Stopped,
            ProbeStatus::Finished => Shown::Finished,
            ProbeStatus::Failed => Shown::Failed,
            ProbeStatus::Stopped => Shown::Stopped,
        }
    }

    fn audit_candidate(&self, attempt: &Attempt) {
        let tokens =
            crate::session::session_record(self.state, self.directory, &attempt.run.session_id)
                .and_then(|record| record.pointer("/usage/subtree/tokens").cloned())
                .map(|tokens| token_count(&tokens))
                .unwrap_or(0);
        harness_audit::publish_with_usage(
            self.directory,
            &self.turn.session_id,
            HarnessAction::LoopCandidate,
            (&self.turn.agent, candidate_code(attempt)),
            Some(u32::from(attempt.index)),
            Some(CandidateUsage {
                cost_usd: attempt.cost,
                tokens,
            }),
        );
    }

    pub(crate) async fn attempt(
        &self,
        folder: &LoopFolder,
        source: &Source,
        index: u8,
        overlay: Option<Overlay>,
    ) -> Option<Attempt> {
        if self.stopped() {
            return None;
        }
        let copy = copied(folder, source, index).await?;
        let place = copy.place();
        let plan = ProbePlan {
            root: &self.turn.session_id,
            agent: &self.turn.agent,
            model: &self.turn.model,
            task: &self.turn.task,
            overlay: overlay.as_ref(),
            index,
            loop_id: &self.loop_id,
            place: &place,
        };
        let (session_id, _marked) = probe::open(self.state, self.directory, &plan)
            .inspect_err(|error| {
                tracing::warn!(%error, "an improvement attempt could not be opened");
            })
            .ok()?;
        let (run, cost) = self.probed(index, &session_id, &plan).await;
        let (changes, unreadable) = read_changes(&copy).await;
        let attempt = Attempt {
            index,
            overlay,
            run,
            external: self.ingested_external(&session_id),
            changes,
            unreadable,
            cost,
        };
        self.audit_candidate(&attempt);
        Some(attempt)
    }

    async fn probed(&self, index: u8, session_id: &str, plan: &ProbePlan<'_>) -> (ProbeRun, f64) {
        self.budget.started(session_id);
        self.show(index, session_id, Shown::Running, 0.0);
        self.publish(ImprovementPhase::Probing);
        let run = probe::run(self.state, self.directory, session_id, plan).await;
        let read = budget::probe_cost(self.state, self.directory, session_id).await;
        let cost = self.budget.cost_or_ceiling(read);
        self.budget.finished(session_id, cost);
        let by_ceiling = self.budget.was_stopped(session_id);
        let run = if by_ceiling {
            ProbeRun {
                status: ProbeStatus::Stopped,
                ..run
            }
        } else {
            run
        };
        self.show(
            index,
            session_id,
            Self::shown_status(&run, by_ceiling),
            cost,
        );
        (run, cost)
    }

    pub(crate) fn watch(&self) -> (CancellationToken, tokio::task::JoinHandle<()>) {
        let done = CancellationToken::new();
        let source: Arc<dyn budget::SpendSource> = Arc::new(budget::StoredSpend {
            state: self.state.clone(),
            directory: self.directory.to_string(),
        });
        let watcher = tokio::spawn(budget::watch(
            self.budget.clone(),
            source,
            Arc::new(budget::AbortStopper),
            done.clone(),
        ));
        (done, watcher)
    }

    pub(crate) fn usable<'b>(&self, attempts: &'b [Attempt]) -> Vec<&'b Attempt> {
        attempts.iter().filter(|attempt| attempt.usable()).collect()
    }

    pub(crate) fn audit(&self, action: HarnessAction, outcome: &str, index: Option<u32>) {
        harness_audit::publish(
            self.directory,
            &self.turn.session_id,
            action,
            &self.turn.agent,
            outcome,
            index,
        );
    }

    fn ingested_external(&self, session_id: &str) -> bool {
        let workspace = crate::project::resolve_project_id(self.directory);
        let repository = crate::session::repository(&self.state.storage, "read_session");
        let mut pending = vec![session_id.to_string()];
        let mut seen = std::collections::HashSet::new();
        while let Some(next) = pending.pop() {
            if !seen.insert(next.clone()) || seen.len() > MAX_SCANNED_SESSIONS {
                return seen.len() > MAX_SCANNED_SESSIONS;
            }
            let messages = crate::session::assemble_messages(self.state, self.directory, &next);
            if super::probe::ingested_external(&messages) {
                return true;
            }
            let children = repository
                .as_ref()
                .and_then(|found| found.child_sessions(&workspace, &next).ok())
                .unwrap_or_default();
            pending.extend(
                children
                    .iter()
                    .filter_map(|child| child.get("id").and_then(Value::as_str))
                    .map(str::to_string),
            );
        }
        false
    }

    pub(crate) fn offer_lesson(&self, answer: &Answer, lesson: &crate::lessons::record::Lesson) {
        let shown = crate::lessons::routes::resource(lesson, self.directory);
        if let Ok(mut board) = self.board.lock() {
            board.pending(shown);
        }
        self.say(
            answer,
            &format!(
                "Suggested lesson, waiting for you to keep or discard it: {}",
                lesson.note()
            ),
        );
    }

    pub(crate) fn say(&self, answer: &Answer, text: &str) {
        answer.say(self.state, self.directory, text);
    }
}

fn token_count(tokens: &Value) -> u64 {
    ["input", "output", "reasoning"]
        .iter()
        .filter_map(|key| tokens.get(*key).and_then(Value::as_u64))
        .sum()
}

async fn copied(folder: &LoopFolder, source: &Source, index: u8) -> Option<ScratchCopy> {
    folder
        .copied(index, source)
        .await
        .inspect_err(|refusal| {
            tracing::warn!(
                code = refusal.code(),
                "an improvement attempt could not be copied"
            );
        })
        .ok()
}

pub(crate) async fn read_changes(copy: &ScratchCopy) -> (Vec<ScratchChange>, bool) {
    match copy.read_changes().await {
        Ok(changes) => (changes, false),
        Err(refusal) => {
            tracing::warn!(
                code = refusal.code(),
                "an improvement attempt's changes could not be read"
            );
            (Vec::new(), true)
        }
    }
}

pub(crate) fn unchosen_outcome(attempts: &[Attempt]) -> &'static str {
    if attempts.iter().any(|attempt| attempt.unreadable) {
        SCRATCH_UNREADABLE
    } else {
        "none_chosen"
    }
}

fn candidate_code(attempt: &Attempt) -> &'static str {
    if attempt.unreadable {
        SCRATCH_UNREADABLE
    } else {
        status_code(attempt.run.status)
    }
}

fn status_code(status: ProbeStatus) -> &'static str {
    match status {
        ProbeStatus::Finished => "finished",
        ProbeStatus::Failed => "failed",
        ProbeStatus::Stopped => "stopped",
    }
}

pub(crate) fn ledger_permission() -> Value {
    json!([{ "permission": "*", "pattern": "*", "action": "deny" }])
}

#[cfg(test)]
#[path = "run_tests.rs"]
mod tests;
