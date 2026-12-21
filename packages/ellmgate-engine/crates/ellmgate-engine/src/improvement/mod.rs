pub(crate) mod apply;
pub(crate) mod budget;
pub(crate) mod checks;
pub(crate) mod eligibility;
pub(crate) mod inputs;
pub(crate) mod overlay;
pub(crate) mod phases;
pub(crate) mod probe;
pub(crate) mod progress;
pub(crate) mod registry;
pub(crate) mod roles;
pub(crate) mod run;
pub(crate) mod scratch;
pub(crate) mod select;
pub(crate) mod turn;
pub(crate) mod view;

use ellmgate_engine_api::improvement::ImprovementPhase;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::AppState;
use crate::harness_audit::HarnessAction;
use crate::permission::Decision;
use budget::Ledger;
use eligibility::Unavailable;
use progress::Board;
use run::Loop;
use scratch::{LoopFolder, Source};
use turn::{Answer, RootTurn};

fn loop_id() -> String {
    let uuid = crate::id_mint::uuid_v4().replace('-', "");
    format!("lp_{}", uuid.chars().take(20).collect::<String>())
}

fn ledger_session(state: &AppState, directory: &str, turn: &RootTurn) -> Option<String> {
    let record = crate::session::create_delegated_session(
        state,
        directory,
        &crate::project::resolve_project_id(directory),
        &turn.session_id,
        format!("Improvement roles (@{})", turn.agent),
        run::ledger_permission(),
        crate::delegation::delegation_record(
            &turn.agent,
            None,
            Some(crate::delegation::Position {
                root: &turn.session_id,
                depth: 1,
            }),
        ),
    );
    record
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

fn closing_text(outcome: &str, attempts: usize, spent: f64, ceiling: f64) -> String {
    let result = match outcome {
        "applied" => "The chosen result was applied to the workspace.",
        "not_applied" => "The chosen result was not applied.",
        "drift" => "Nothing was applied because the workspace changed.",
        "no_change" => "The chosen result changes no files.",
        "none_chosen" => "No result was good enough to apply.",
        "scratch_unreadable" => {
            "The changes an attempt made could not be read, so nothing was applied."
        }
        "stopped" => "The improvement loop was stopped before anything was applied.",
        "external_content" => {
            "An attempt read web or other external content, so the improvement loop applied nothing and kept no lesson. Ask again without the loop if you want that result."
        }
        _ => "The improvement loop could not run.",
    };
    format!(
        "Improvement loop: {attempts} attempt(s), US${spent:.4} of the US${ceiling:.2} ceiling. {result}"
    )
}

async fn drive_loop(run: &Loop<'_>, answer: &Answer) -> &'static str {
    let Ok(folder) = LoopFolder::create(&run.loop_id) else {
        return "scratch_failed";
    };
    let source = match Source::captured(&run.state.storage, run.place.0, run.directory).await {
        Ok(source) => source,
        Err(refusal) => {
            folder.removed().await;
            return refusal.code();
        }
    };
    let (done, watcher) = run.watch();
    let attempts = phases::attempts(run, &folder, &source).await;
    let decided = phases::decided(run, answer, &attempts).await;
    phases::reflected(run, answer, &attempts, &decided).await;
    done.cancel();
    let _ = watcher.await;
    drop(attempts);
    folder.removed().await;
    let spent = run.budget.settled();
    run.say(
        answer,
        &closing_text(
            decided.outcome,
            run_attempts(run),
            spent,
            run.budget.ceiling(),
        ),
    );
    decided.outcome
}

fn run_attempts(run: &Loop<'_>) -> usize {
    run.board
        .lock()
        .map(|board| board.event(ImprovementPhase::Finished, 0.0).probes.len())
        .unwrap_or(0)
}

async fn run_loop(
    state: &AppState,
    directory: &str,
    turn: &RootTurn,
    place: (&str, &str),
    ceiling: f64,
) -> anyhow::Result<Value> {
    let view = view::for_agent(&turn.agent);
    let loop_id = loop_id();
    let stop: CancellationToken = crate::abort::register(&turn.session_id);
    let ledger = ledger_session(state, directory, turn)
        .ok_or_else(|| anyhow::anyhow!("the improvement loop could not start"))?;
    let budget = Ledger::new(ceiling);
    let run = Loop {
        state,
        directory,
        turn,
        place,
        view: &view,
        loop_id: loop_id.clone(),
        ledger_session: ledger,
        stop,
        role_stop: budget.role_stop(),
        budget,
        board: std::sync::Mutex::new(Board::new(directory, &turn.session_id, &loop_id, ceiling)),
    };
    run.audit(HarnessAction::LoopStarted, "started", None);
    run.publish(ImprovementPhase::Starting);
    let answer = Answer::open(state, directory, turn, place);
    let outcome = drive_loop(&run, &answer).await;
    let finish = if run.stopped() { "cancelled" } else { "stop" };
    run.audit(HarnessAction::LoopFinished, outcome, None);
    run.publish(ImprovementPhase::Finished);
    crate::abort::clear(&turn.session_id);
    let finished = answer.finish(state, directory, finish);
    crate::run_usage::settle(state, directory, &turn.session_id).await;
    Ok(finished)
}

fn refused(
    state: &AppState,
    directory: &str,
    turn: &RootTurn,
    place: (&str, &str),
    reason: Unavailable,
) -> Value {
    turn::refused(state, directory, turn, place, reason.message())
}

fn ceiling_for(
    state: &AppState,
    directory: &str,
    turn: &RootTurn,
    requested: bool,
) -> Result<f64, Option<Unavailable>> {
    let view = view::for_agent(&turn.agent);
    let root = eligibility::is_root(state, directory, &turn.session_id);
    let ceiling = eligibility::available(&view, root, requested)
        .map_err(|reason| requested.then_some(reason))?;
    let table = crate::providers::model_cost(directory, &turn.model.0, &turn.model.1);
    if !eligibility::cost_known(&table) {
        return Err(requested.then_some(Unavailable::UnknownCost));
    }
    Ok(ceiling)
}

const POLICY_REFUSED: &str = "Policy did not allow the improvement loop for this agent.";

async fn policy_permits(state: &AppState, directory: &str, turn: &RootTurn) -> bool {
    matches!(
        eligibility::permitted(state, directory, &turn.session_id, &turn.agent).await,
        Decision::Allowed
    )
}

pub(crate) async fn run_instead(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
    place: (&str, &str),
) -> Option<anyhow::Result<Value>> {
    let turn = turn::root_turn(state, directory, session_id, agent)?;
    crate::lessons::turn_context::hand_over(crate::lessons::turn_context::TurnContext {
        session_id: session_id.to_string(),
        query: turn.task.clone(),
    });
    let requested = registry::take_request(session_id, &turn.user_message_id);
    let ceiling = match ceiling_for(state, directory, &turn, requested) {
        Ok(ceiling) => ceiling,
        Err(reason) => {
            return reason.map(|reason| Ok(refused(state, directory, &turn, place, reason)));
        }
    };
    let Some(_running) = registry::begin_loop(session_id) else {
        return requested.then(|| Ok(refused(state, directory, &turn, place, Unavailable::Busy)));
    };
    if !policy_permits(state, directory, &turn).await {
        return requested.then(|| {
            Ok(turn::refused(
                state,
                directory,
                &turn,
                place,
                POLICY_REFUSED,
            ))
        });
    }
    crate::lessons::turn_context::take(session_id);
    Some(run_loop(state, directory, &turn, place, ceiling).await)
}

pub(crate) fn available_for(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> Result<(), Unavailable> {
    let view = view::for_agent(agent);
    let root = eligibility::is_root(state, directory, session_id);
    if registry::loop_running(session_id) {
        return Err(Unavailable::Busy);
    }
    eligibility::available(&view, root, true).map(drop)
}

#[cfg(test)]
#[path = "defaults_tests.rs"]
mod defaults_tests;
