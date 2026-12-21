use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use serde_json::Value;

use super::record::Lesson;
use crate::AppState;
use crate::event_hub::Notice;
use crate::event_kind::EventKind;
use crate::improvement::checks::{CheckCounts, check_result};

const LENGTH_FINISH: &str = "length";
const JUDGED_LIMIT: usize = 256;
const JUDGED_FOR_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    Better,
    Neutral,
    Worse,
}

#[derive(Clone)]
struct InUse {
    state: AppState,
    directory: String,
    workspace: String,
    ids: Vec<String>,
    checks: CheckCounts,
}

#[derive(Clone)]
struct Judged {
    state: AppState,
    directory: String,
    workspace: String,
    ids: Vec<String>,
    messages: Vec<String>,
    verdict: Verdict,
    at: u64,
}

#[derive(Default)]
struct Ledger {
    in_use: HashMap<String, InUse>,
    judged: HashMap<String, Judged>,
}

static LEDGER: Mutex<Option<Ledger>> = Mutex::new(None);
static LISTENER: Mutex<bool> = Mutex::new(false);

fn with_ledger<T>(work: impl FnOnce(&mut Ledger) -> T) -> T {
    let mut guard = LEDGER.lock().unwrap_or_else(PoisonError::into_inner);
    work(guard.get_or_insert_with(Ledger::default))
}

pub(crate) fn verdict(finish: &str, checks: CheckCounts) -> Verdict {
    let ran = checks.passed > 0 || checks.failed > 0;
    if finish == LENGTH_FINISH || checks.last_failed {
        Verdict::Worse
    } else if ran {
        Verdict::Better
    } else {
        Verdict::Neutral
    }
}

pub(crate) fn scored(lesson: &Lesson, verdict: Verdict, now: u64) -> Lesson {
    let (wins, losses) = match verdict {
        Verdict::Better => (lesson.wins.saturating_add(1), lesson.losses),
        Verdict::Neutral => (lesson.wins, lesson.losses),
        Verdict::Worse => (lesson.wins, lesson.losses.saturating_add(1)),
    };
    let next = Lesson {
        wins,
        losses,
        updated_at: now,
        ..lesson.clone()
    };
    Lesson {
        retired: next.retired || next.retirement_due(),
        ..next
    }
}

pub(crate) fn undone(lesson: &Lesson, judged: Verdict, now: u64) -> Lesson {
    let wins = match judged {
        Verdict::Better => lesson.wins.saturating_sub(1),
        Verdict::Neutral | Verdict::Worse => lesson.wins,
    };
    let next = Lesson {
        wins,
        losses: lesson.losses.saturating_add(1),
        updated_at: now,
        ..lesson.clone()
    };
    Lesson {
        retired: next.retired || next.retirement_due(),
        ..next
    }
}

fn rescore(target: &Judged, session_id: &str, change: impl Fn(&Lesson) -> Lesson) {
    let now = crate::clock::now_ms();
    for lesson in super::store::listed(&target.state.storage, &target.workspace, None, now) {
        if !target.ids.contains(&lesson.id) {
            continue;
        }
        let next = change(&lesson);
        if super::store::write(&target.state.storage, &next).is_ok()
            && next.retired
            && !lesson.retired
        {
            crate::harness_audit::publish(
                &target.directory,
                session_id,
                crate::harness_audit::HarnessAction::LessonRetired,
                &next.persona,
                "retired",
                None,
            );
        }
    }
}

fn last_turn(state: &AppState, directory: &str, session_id: &str) -> (String, Vec<String>) {
    let messages = crate::session::assemble_messages(state, directory, session_id);
    let assistant = messages
        .iter()
        .rev()
        .filter_map(|message| message.get("info"))
        .find(|info| info.get("role").and_then(Value::as_str) == Some("assistant"));
    let finish = assistant
        .and_then(|info| info.get("finish"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let ids = assistant
        .map(|info| {
            ["id", "parentId"]
                .iter()
                .filter_map(|key| info.get(*key).and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    (finish, ids)
}

fn finished(session_id: &str) {
    let Some(used) = with_ledger(|ledger| ledger.in_use.get(session_id).cloned()) else {
        return;
    };
    let (finish, messages) = last_turn(&used.state, &used.directory, session_id);
    let result = verdict(&finish, used.checks);
    let judged = Judged {
        state: used.state,
        directory: used.directory,
        workspace: used.workspace,
        ids: used.ids,
        messages,
        verdict: result,
        at: crate::clock::now_ms(),
    };
    rescore(&judged, session_id, |lesson| {
        scored(lesson, result, judged.at)
    });
    with_ledger(|ledger| {
        ledger.in_use.remove(session_id);
        if result != Verdict::Worse {
            remember_judged(ledger, session_id, judged);
        }
    });
}

fn remember_judged(ledger: &mut Ledger, session_id: &str, judged: Judged) {
    let now = judged.at;
    ledger
        .judged
        .retain(|_, earlier| now.saturating_sub(earlier.at) < JUDGED_FOR_MS);
    if ledger.judged.len() >= JUDGED_LIMIT
        && let Some(oldest) = ledger
            .judged
            .iter()
            .min_by_key(|(_, earlier)| earlier.at)
            .map(|(id, _)| id.clone())
    {
        ledger.judged.remove(&oldest);
    }
    ledger.judged.insert(session_id.to_string(), judged);
}

fn reverted(session_id: &str) {
    let Some(judged) = with_ledger(|ledger| ledger.judged.get(session_id).cloned()) else {
        return;
    };
    let revert = crate::session::session_record(&judged.state, &judged.directory, session_id)
        .and_then(|record| record.get("revert").cloned())
        .and_then(|revert| {
            revert
                .get("messageId")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    if revert.is_some_and(|message| judged.messages.contains(&message)) {
        with_ledger(|ledger| ledger.judged.remove(session_id));
        let now = crate::clock::now_ms();
        rescore(&judged, session_id, |lesson| {
            undone(lesson, judged.verdict, now)
        });
    }
}

fn observe(notice: &Notice) {
    if let Some((session_id, passed)) = check_result(notice) {
        with_ledger(|ledger| {
            if let Some(used) = ledger.in_use.get_mut(&session_id) {
                used.checks.record(passed);
            }
        });
        return;
    }
    let session_id = notice
        .payload
        .get("properties")
        .and_then(|properties| properties.get("sessionId"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    match notice.kind {
        Some(EventKind::TurnFinished) => finished(&session_id),
        Some(EventKind::SessionChanged) => reverted(&session_id),
        _ => {}
    }
}

async fn listen(mut events: tokio::sync::broadcast::Receiver<Notice>) {
    loop {
        match events.recv().await {
            Ok(notice) => observe(&notice),
            Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "lesson outcome tracking missed events");
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
        }
    }
}

fn ensure_listener() {
    let mut started = LISTENER.lock().unwrap_or_else(PoisonError::into_inner);
    if *started {
        return;
    }
    let events = crate::event_hub::subscribe();
    let spawned = std::thread::Builder::new()
        .name(String::from("lesson-outcomes"))
        .spawn(move || {
            match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime.block_on(listen(events)),
                Err(error) => tracing::warn!(%error, "lesson outcomes are not tracked"),
            }
        });
    *started = spawned.is_ok();
}

pub(crate) struct Used<'a> {
    pub state: &'a AppState,
    pub directory: &'a str,
    pub workspace: &'a str,
    pub session_id: &'a str,
    pub ids: Vec<String>,
}

pub(crate) fn used(record: Used<'_>) {
    if record.ids.is_empty() {
        return;
    }
    ensure_listener();
    with_ledger(|ledger| {
        ledger.judged.remove(record.session_id);
        ledger.in_use.insert(
            record.session_id.to_string(),
            InUse {
                state: record.state.clone(),
                directory: record.directory.to_string(),
                workspace: record.workspace.to_string(),
                ids: record.ids,
                checks: CheckCounts::default(),
            },
        );
    });
}

#[cfg(test)]
pub(crate) fn tracked(session_id: &str) -> bool {
    with_ledger(|ledger| ledger.in_use.contains_key(session_id))
}

#[cfg(test)]
#[path = "outcome_tests.rs"]
mod tests;
