pub(crate) mod injection;
pub(crate) mod kinds;
pub(crate) mod outcome;
pub(crate) mod prompt;
pub(crate) mod record;
pub(crate) mod routes;
pub(crate) mod screen;
pub(crate) mod store;
pub(crate) mod text;
pub(crate) mod turn_context;

use ellmgate_engine_config::ImprovementPolicy;
use serde::Deserialize;

use crate::AppState;
use crate::harness_audit::{self, HarnessAction};
use crate::improvement::view::{self, View};
use record::{Evidence, Lesson, LessonDraft, LessonRejection, Provenance};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireDraft {
    kind: String,
    #[serde(default)]
    subject: Option<String>,
}

pub(crate) fn draft_of(reply: &str) -> Result<Option<LessonDraft>, LessonRejection> {
    let Some(value) = crate::improvement::overlay::json_object(reply) else {
        return Err(LessonRejection::Unreadable);
    };
    if value.as_object().is_some_and(serde_json::Map::is_empty) {
        return Ok(None);
    }
    let wire =
        serde_json::from_value::<WireDraft>(value).map_err(|_| LessonRejection::Unreadable)?;
    let kind = kinds::LessonKind::named(&wire.kind).ok_or(LessonRejection::Unreadable)?;
    Ok(Some(LessonDraft {
        kind,
        subject: wire.subject.filter(|subject| !subject.is_empty()),
    }))
}

pub(crate) fn globally_off(policy: Option<&ImprovementPolicy>) -> bool {
    policy.is_none_or(|policy| !policy.lessons)
}

pub(crate) fn purge_when_off(state: &AppState, agent: &str, view: &View) -> bool {
    if globally_off(view::policy().as_ref()) {
        store::purge(&state.storage, None, None);
        return true;
    }
    if !view.lessons {
        store::purge(&state.storage, None, Some(agent));
        return true;
    }
    false
}

pub(crate) struct Reflection<'a> {
    pub directory: &'a str,
    pub session_id: &'a str,
    pub agent: &'a str,
    pub reply: &'a str,
    pub evidence: Evidence,
    pub model: &'a (String, String),
    pub applied: &'a [String],
}

fn lesson_from(reflection: &Reflection<'_>, draft: LessonDraft, view: &View) -> Lesson {
    let now = crate::clock::now_ms();
    Lesson {
        id: record::new_id(),
        workspace: crate::memory::workspace_key(reflection.directory),
        persona: reflection.agent.to_string(),
        kind: draft.kind,
        subject: draft.subject,
        status: record::LessonStatus::Pending,
        evidence: reflection.evidence.clone(),
        provenance: Provenance {
            persona: reflection.agent.to_string(),
            harness_version: view.harness_version,
            model: reflection.model.1.clone(),
            provider: reflection.model.0.clone(),
            date: now,
        },
        created_at: now,
        updated_at: now,
        expires_at: now.saturating_add(record::LIFETIME_MS),
        kept_at: None,
        wins: 0,
        losses: 0,
        retired: false,
    }
}

fn kept(state: &AppState, reflection: &Reflection<'_>) -> Result<Option<Lesson>, LessonRejection> {
    let view = view::for_agent(reflection.agent);
    let config = crate::config_get::config_get_internal(reflection.directory);
    if purge_when_off(state, reflection.agent, &view) {
        return Err(LessonRejection::Disabled);
    }
    let Some(draft) = draft_of(reflection.reply)? else {
        return Ok(None);
    };
    let tools = crate::tools::tool_ids_list(reflection.directory);
    screen::screen(&draft, reflection.applied, &config, &tools)?;
    let lesson = lesson_from(reflection, draft, &view);
    store::save(&state.storage, &lesson, view.max_kept)?;
    Ok(Some(lesson))
}

pub(crate) fn keep(state: &AppState, reflection: &Reflection<'_>) -> Option<Lesson> {
    match kept(state, reflection) {
        Ok(Some(lesson)) => {
            harness_audit::publish(
                reflection.directory,
                reflection.session_id,
                HarnessAction::LessonStored,
                reflection.agent,
                "pending",
                None,
            );
            Some(lesson)
        }
        Ok(None) | Err(LessonRejection::Disabled) => None,
        Err(rejection) => {
            harness_audit::publish(
                reflection.directory,
                reflection.session_id,
                HarnessAction::LessonRefused,
                reflection.agent,
                rejection.code(),
                None,
            );
            None
        }
    }
}

pub(crate) fn block_for_turn(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> Option<String> {
    let context = turn_context::take(session_id)?;
    let view = view::for_agent(agent);
    if purge_when_off(state, agent, &view) {
        return None;
    }
    let workspace = crate::memory::workspace_key(directory);
    let lessons = store::listed(
        &state.storage,
        &workspace,
        Some(agent),
        crate::clock::now_ms(),
    );
    let chosen = prompt::ranked(&lessons, &context.query);
    outcome::used(outcome::Used {
        state,
        directory,
        workspace: &workspace,
        session_id: &context.session_id,
        ids: chosen.iter().map(|lesson| lesson.id.clone()).collect(),
    });
    prompt::block(&chosen)
}

#[cfg(test)]
#[path = "lessons_tests.rs"]
mod tests;
