mod action;
pub(crate) mod background;
mod budget;
mod delegate;
mod events;
mod feedback;
pub(crate) mod history;
pub(crate) mod in_flight;
pub(crate) mod label;
mod remind;
mod run_script;
pub(crate) mod set;
pub(crate) mod stage;
mod step;

use ellmgate_engine_config::{Trigger, TriggerAction};
use serde_json::Value;

pub(crate) use step::{Ending, StepScope, StepVerdict, TriggerSet};

use action::{ActionContext, ActionKind, ActionOutcome, ActionResult};
use events::{FinishedChild, StepFacts, TriggerEvent};

pub(crate) fn start() {
    background::listen();
    stage::sweep_at_start();
}

#[cfg(test)]
pub(crate) fn sweep_left_behind() {
    stage::sweep();
}

pub(crate) async fn after_step(scope: &StepScope<'_>) -> StepVerdict {
    background::listen();
    stage::sweep();
    let finished = background::take(scope.session_id);
    if label::active() {
        return StepVerdict::Proceed;
    }
    let Some(set) = set::for_agent(scope.agent) else {
        return StepVerdict::Proceed;
    };
    if scope.ending == Ending::PolicyOrHalt {
        budget::end_turn(scope.session_id, scope.assistant_id);
        return StepVerdict::Proceed;
    }
    let events = step_events(scope, &finished);
    let results = run_and_record(scope, &set, events).await;
    let verdict = verdict(scope, &set, &results);
    if scope.ending != Ending::Continuing && verdict == StepVerdict::Proceed {
        budget::end_turn(scope.session_id, scope.assistant_id);
    }
    verdict
}

async fn run_and_record(
    scope: &StepScope<'_>,
    set: &TriggerSet,
    events: Vec<TriggerEvent>,
) -> Vec<ActionResult> {
    let mut held = in_flight::StepResults::new(scope.session_id);
    let results = StepRun::new(scope, set, &mut held).run(events).await;
    if let Some(text) = feedback::render(&results) {
        feedback::post(scope, &text, &results);
    }
    results
}

fn verdict(scope: &StepScope<'_>, set: &TriggerSet, results: &[ActionResult]) -> StepVerdict {
    let wants_more = scope.ending == Ending::ModelFinished
        && !crate::abort::stop_requested(scope.abort, scope.session_id)
        && results
            .iter()
            .any(|result| result.outcome.needs_attention());
    if wants_more
        && budget::with_turn(scope.session_id, scope.assistant_id, |budget| {
            budget.continue_turn(set.max_retries)
        })
    {
        StepVerdict::ContinueTurn
    } else {
        StepVerdict::Proceed
    }
}

fn step_parts(scope: &StepScope<'_>) -> (Vec<Value>, Vec<String>) {
    let parts = crate::session::message_parts(scope.state, scope.directory, scope.assistant_id);
    let tools: Vec<Value> = parts
        .iter()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("tool"))
        .filter(|part| {
            part.get("callId")
                .and_then(Value::as_str)
                .is_some_and(|id| scope.call_ids.iter().any(|call| call == id))
        })
        .cloned()
        .collect();
    let step_start = parts
        .iter()
        .rposition(|part| part.get("type").and_then(Value::as_str) == Some("step-start"))
        .unwrap_or(0);
    let files = parts[step_start..]
        .iter()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("patch"))
        .filter_map(|part| part.get("files").and_then(Value::as_array))
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    (tools, files)
}

fn step_events(scope: &StepScope<'_>, finished: &[FinishedChild]) -> Vec<TriggerEvent> {
    let (tool_parts, patch_files) = step_parts(scope);
    let shell = crate::tools::bash::shell(scope.directory);
    let heavy = |command: &str, cwd: &str| {
        crate::resources::heavy_shell::heavy(&crate::resources::heavy_shell::HeavyCall {
            command,
            shell: &shell,
            cwd: if cwd.is_empty() { scope.cwd } else { cwd },
            session_id: Some(scope.session_id),
            cancel: None,
        })
    };
    let facts = StepFacts {
        tool_parts: &tool_parts,
        patch_files: &patch_files,
        worktree: scope.worktree,
        files_changed: scope.files_changed,
        ending: scope.ending,
        background: finished,
    };
    events::classify(&facts, &heavy)
}

struct StepRun<'s, 'a> {
    held: &'s mut in_flight::StepResults,
    scope: &'s StepScope<'a>,
    set: &'s TriggerSet,
    used: usize,
    check_failed: bool,
    results: Vec<ActionResult>,
}

impl<'s, 'a> StepRun<'s, 'a> {
    fn new(
        scope: &'s StepScope<'a>,
        set: &'s TriggerSet,
        held: &'s mut in_flight::StepResults,
    ) -> Self {
        Self {
            held,
            scope,
            set,
            used: 0,
            check_failed: false,
            results: Vec::new(),
        }
    }

    async fn run(mut self, events: Vec<TriggerEvent>) -> Vec<ActionResult> {
        for event in events {
            self.fire(event).await;
        }
        if let Some(exit) = self.first_failed_script()
            && !self.check_failed
        {
            self.fire(TriggerEvent::CheckFailed { exit, depth: 1 })
                .await;
        }
        self.results
    }

    fn first_failed_script(&self) -> Option<i32> {
        self.results.iter().find_map(|result| match result.outcome {
            ActionOutcome::Failed { exit } if result.kind == ActionKind::Script => Some(exit),
            _ => None,
        })
    }

    async fn fire(&mut self, event: TriggerEvent) {
        if matches!(event, TriggerEvent::CheckFailed { .. }) {
            self.check_failed = true;
        }
        let matching: Vec<(usize, &Trigger)> = self
            .set
            .triggers
            .iter()
            .enumerate()
            .filter(|(_, trigger)| trigger.event == event.kind())
            .collect();
        for (index, trigger) in matching {
            let result = self.attempt(index, trigger, &event).await;
            self.held.hold(
                &result.id,
                history::held_now(self.scope.assistant_id, self.scope.session_id, &result),
            );
            feedback::report(self.scope.directory, self.scope.session_id, &result);
            self.results.push(result);
        }
    }

    async fn attempt(
        &mut self,
        index: usize,
        trigger: &Trigger,
        event: &TriggerEvent,
    ) -> ActionResult {
        let (kind, name) = described(&trigger.action);
        let context = ActionContext {
            scope: self.scope,
            event,
        };
        let (outcome, detail) = if context.stopped() {
            (
                ActionOutcome::Skipped("stopped"),
                String::from("Not run: the turn was stopped."),
            )
        } else {
            match budget::with_turn(self.scope.session_id, self.scope.assistant_id, |budget| {
                budget.take(self.used)
            }) {
                Err(limit) => (
                    ActionOutcome::Refused(String::from("limit")),
                    limit.message(),
                ),
                Ok(()) => {
                    self.used += 1;
                    perform(&context, self.set, &trigger.action).await
                }
            }
        };
        ActionResult {
            id: crate::id_mint::mint_string(crate::id_mint::EidKind::TriggerResult),
            event: event.clone(),
            kind,
            name,
            index: u32::try_from(index).unwrap_or(u32::MAX),
            outcome,
            detail,
            finished_ms: crate::clock::now_ms(),
        }
    }
}

fn described(action: &TriggerAction) -> (ActionKind, String) {
    match action {
        TriggerAction::RunScript { script } => (ActionKind::Script, script.clone()),
        TriggerAction::DelegateCheck { persona, .. } => (ActionKind::Delegate, persona.clone()),
        TriggerAction::Remind { .. } => (ActionKind::Remind, String::from("reminder")),
    }
}

async fn perform(
    context: &ActionContext<'_, '_>,
    set: &TriggerSet,
    action: &TriggerAction,
) -> (ActionOutcome, String) {
    match action {
        TriggerAction::RunScript { script } => run_script::run(context, set, script).await,
        TriggerAction::DelegateCheck { persona, prompt } => {
            delegate::run(context, persona, prompt).await
        }
        TriggerAction::Remind { text } => remind::run(text),
    }
}

#[cfg(test)]
#[path = "events_tests.rs"]
mod events_tests;

#[cfg(test)]
#[path = "stage_tests.rs"]
mod stage_tests;

#[cfg(test)]
#[path = "budget_tests.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "feedback_tests.rs"]
mod feedback_tests;

#[cfg(test)]
#[path = "delegate_tests.rs"]
mod delegate_tests;

#[cfg(test)]
#[path = "label_tests.rs"]
mod label_tests;

#[cfg(test)]
#[path = "history_tests.rs"]
mod history_tests;
