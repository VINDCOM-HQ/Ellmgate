use ellmgate_engine_api::improvement::ImprovementPhase;

use super::apply::{self, ApplyScope};
use super::checks::CheckCounts;
use super::inputs::{self, FirstAttempt};
use super::overlay;
use super::roles::Role;
use super::run::{Attempt, Loop, hard_task};
use super::scratch::{LoopFolder, Source};
use super::select;
use super::turn::Answer;
use crate::harness_audit::HarnessAction;

const APPLIED: &str = "applied";
pub(crate) const EXTERNAL_CONTENT: &str = "external_content";

pub(crate) fn lesson_allowed(outcome: &str, checks: &CheckCounts) -> bool {
    outcome == APPLIED && (checks.passed > 0 || checks.failed > 0) && !checks.last_failed
}

pub(crate) struct Decided {
    pub outcome: &'static str,
    pub chosen: Option<usize>,
}

async fn candidates(
    run: &Loop<'_>,
    folder: &LoopFolder,
    source: &Source,
    base: &Attempt,
) -> Vec<Attempt> {
    let wanted = usize::try_from(run.view.candidates).unwrap_or(0);
    if wanted == 0 || !hard_task(&base.run) || !run.budget.affords_another() {
        return Vec::new();
    }
    run.publish(ImprovementPhase::Proposing);
    let bounds = run.bounds();
    let first = FirstAttempt {
        steps: base.run.steps,
        finish: &base.run.finish,
        outcome: &base.outcome(),
    };
    let input = inputs::proposer(&run.turn.task, &first, &bounds, wanted);
    let Some(reply) = run.role(Role::Proposer, &input).await else {
        return Vec::new();
    };
    let config = crate::config_get::config_get_internal(run.directory);
    let overlays = overlay::proposed(&reply, &bounds, wanted, &config);
    let attempts = overlays.into_iter().enumerate().map(|(position, found)| {
        let index = u8::try_from(position + 1).unwrap_or(u8::MAX);
        run.attempt(folder, source, index, Some(found))
    });
    futures_util::future::join_all(attempts)
        .await
        .into_iter()
        .flatten()
        .collect()
}

async fn composed(
    run: &Loop<'_>,
    folder: &LoopFolder,
    source: &Source,
    tried: &[Attempt],
) -> Option<Attempt> {
    let finished: Vec<(&overlay::Overlay, select::Outcome)> = run
        .usable(tried)
        .into_iter()
        .filter_map(|attempt| {
            attempt
                .overlay
                .as_ref()
                .map(|found| (found, attempt.outcome()))
        })
        .collect();
    if finished.is_empty() || !run.budget.affords_another() || run.stopped() {
        return None;
    }
    run.publish(ImprovementPhase::Composing);
    let bounds = run.bounds();
    let pairs: Vec<(&overlay::Overlay, &select::Outcome)> = finished
        .iter()
        .map(|(found, outcome)| (*found, outcome))
        .collect();
    let input = inputs::composer(&run.turn.task, &pairs, &bounds);
    let reply = run.role(Role::Composer, &input).await?;
    let config = crate::config_get::config_get_internal(run.directory);
    let combined = overlay::proposed(&reply, &bounds, 1, &config)
        .into_iter()
        .next()?;
    if !run.budget.affords_another() {
        return None;
    }
    let index = u8::try_from(tried.len() + 1).unwrap_or(u8::MAX);
    run.attempt(folder, source, index, Some(combined)).await
}

pub(crate) async fn attempts(run: &Loop<'_>, folder: &LoopFolder, source: &Source) -> Vec<Attempt> {
    run.publish(ImprovementPhase::Base);
    let Some(base) = run.attempt(folder, source, 0, None).await else {
        return Vec::new();
    };
    if base.external {
        return vec![base];
    }
    let mut all = candidates(run, folder, source, &base).await;
    if let Some(extra) = composed(run, folder, source, &all).await {
        all.push(extra);
    }
    std::iter::once(base).chain(all).collect()
}

pub(crate) async fn selected(run: &Loop<'_>, attempts: &[Attempt]) -> Option<usize> {
    let usable: Vec<(usize, &Attempt)> = attempts
        .iter()
        .enumerate()
        .filter(|(_, attempt)| attempt.usable())
        .collect();
    let chosen = match usable.as_slice() {
        [] => None,
        [(only, _)] => Some(*only),
        many => {
            run.publish(ImprovementPhase::Selecting);
            let outcomes: Vec<select::Outcome> =
                many.iter().map(|(_, attempt)| attempt.outcome()).collect();
            match select::ballot(&run.turn.task, &outcomes, select::random_draw) {
                Some(ballot) => run
                    .role(Role::Selector, &ballot.text)
                    .await
                    .and_then(|text| select::chosen(&ballot, &text))
                    .and_then(|position| many.get(position).map(|(index, _)| *index)),
                None => None,
            }
        }
    };
    let index = chosen.map(|found| u32::from(attempts[found].index));
    run.audit(
        HarnessAction::LoopSelected,
        if chosen.is_some() { "selected" } else { "none" },
        index,
    );
    chosen
}

fn listed(paths: &[String]) -> String {
    paths
        .iter()
        .map(|path| format!("- {path}"))
        .collect::<Vec<String>>()
        .join("\n")
}

pub(crate) async fn applied(run: &Loop<'_>, answer: &Answer, attempt: &Attempt) -> &'static str {
    run.publish(ImprovementPhase::Applying);
    let plan = apply::plan(&attempt.changes, std::path::Path::new(run.place.0));
    if !plan.skipped.is_empty() {
        run.say(
            answer,
            &format!(
                "These files are binary or larger than 1 MiB, so they were not applied:\n{}",
                listed(&plan.skipped)
            ),
        );
    }
    if !plan.drifted.is_empty() {
        run.say(
            answer,
            &format!(
                "These files changed in the workspace while the attempts ran, so nothing was applied. The chosen changes are below.\n{}\n\n{}",
                listed(&plan.drifted),
                apply::shown_diff(&attempt.changes)
            ),
        );
        return "drift";
    }
    let Some(patch) = plan.patch else {
        return "no_change";
    };
    let scope = ApplyScope {
        state: run.state,
        directory: run.directory,
        session_id: &run.turn.session_id,
        assistant_id: &answer.id(),
        agent: &run.turn.agent,
        worktree: run.place.0,
    };
    let workspace = std::path::Path::new(run.place.0);
    if apply::run_patch(&scope, &patch, || {
        apply::still_current(&attempt.changes, workspace)
    })
    .await
    {
        "applied"
    } else {
        "not_applied"
    }
}

pub(crate) async fn reflected(
    run: &Loop<'_>,
    answer: &Answer,
    attempts: &[Attempt],
    decided: &Decided,
) {
    let Some(chosen) = decided.chosen else {
        return;
    };
    let checks = attempts[chosen].run.checks;
    if !run.view.lessons || run.stopped() || !lesson_allowed(decided.outcome, &checks) {
        return;
    }
    run.publish(ImprovementPhase::Reflecting);
    let outcomes: Vec<select::Outcome> = attempts.iter().map(Attempt::outcome).collect();
    let input = inputs::reflector(&run.turn.task, &outcomes, Some(chosen));
    let Some(reply) = run.role(Role::Reflector, &input).await else {
        return;
    };
    let applied: Vec<String> = attempts[chosen]
        .changes
        .iter()
        .filter(|change| change.appliable())
        .map(|change| change.path.clone())
        .collect();
    let evidence = crate::lessons::record::Evidence {
        loop_id: run.loop_id.clone(),
        session_id: run.turn.session_id.clone(),
        candidate: attempts[chosen].index,
    };
    let kept = crate::lessons::keep(
        run.state,
        &crate::lessons::Reflection {
            directory: run.directory,
            session_id: &run.turn.session_id,
            agent: &run.turn.agent,
            reply: &reply,
            evidence,
            model: &run.turn.model,
            applied: &applied,
        },
    );
    if let Some(lesson) = kept {
        run.offer_lesson(answer, &lesson);
    }
}

pub(crate) async fn decided(run: &Loop<'_>, answer: &Answer, attempts: &[Attempt]) -> Decided {
    if run.stopped() {
        return Decided {
            outcome: "stopped",
            chosen: None,
        };
    }
    if attempts.iter().any(|attempt| attempt.external) {
        run.audit(HarnessAction::LoopSelected, EXTERNAL_CONTENT, None);
        return Decided {
            outcome: EXTERNAL_CONTENT,
            chosen: None,
        };
    }
    let chosen = selected(run, attempts).await;
    let outcome = match chosen {
        Some(index) if !run.stopped() => {
            let summary = attempts[index].run.summary.trim();
            if !summary.is_empty() {
                run.say(answer, summary);
            }
            applied(run, answer, &attempts[index]).await
        }
        Some(_) => "stopped",
        None => super::run::unchosen_outcome(attempts),
    };
    Decided { outcome, chosen }
}

#[cfg(test)]
#[path = "phases_tests.rs"]
mod tests;
