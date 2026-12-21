use axum::extract::{Path, State};
use axum::http::StatusCode;
use ellmgate_engine_api::improvement::{
    HarnessLesson, LessonEvidence, LessonKind, LessonProvenance, LessonStatus, LessonsCleared,
};
use ellmgate_engine_api::timestamp::Timestamp;
use serde::Deserialize;

use super::record::{Lesson, LessonStatus as Stored, is_lesson_id};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Query, Workspace};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LessonQuery {
    persona: Option<String>,
}

fn timestamp(ms: u64) -> Timestamp {
    Timestamp::from_millis(ms)
}

fn kind_of(lesson: &Lesson) -> LessonKind {
    serde_json::from_value(serde_json::json!(lesson.kind.name()))
        .unwrap_or(LessonKind::NarrowSearchScope)
}

pub(crate) fn resource(lesson: &Lesson, workspace_path: &str) -> HarnessLesson {
    HarnessLesson {
        id: lesson.id.clone(),
        workspace_path: workspace_path.to_string(),
        persona: lesson.persona.clone(),
        kind: kind_of(lesson),
        subject: lesson.subject.clone(),
        note: lesson.note(),
        status: match lesson.status {
            Stored::Pending => LessonStatus::Pending,
            Stored::Kept => LessonStatus::Kept,
        },
        evidence: LessonEvidence {
            loop_id: lesson.evidence.loop_id.clone(),
            session_id: lesson.evidence.session_id.clone(),
            candidate: u32::from(lesson.evidence.candidate),
        },
        provenance: LessonProvenance {
            persona: lesson.provenance.persona.clone(),
            harness_version: lesson.provenance.harness_version,
            provider_id: lesson.provenance.provider.clone(),
            model_id: lesson.provenance.model.clone(),
            recorded_at: timestamp(lesson.provenance.date),
        },
        created_at: timestamp(lesson.created_at),
        expires_at: timestamp(lesson.expires_at),
        kept_at: lesson.kept_at.map(timestamp),
        wins: u32::from(lesson.wins),
        losses: u32::from(lesson.losses),
        retired: lesson.retired,
    }
}

fn purged_if_off(state: &AppState) {
    if super::globally_off(crate::improvement::view::policy().as_ref()) {
        super::store::purge(&state.storage, None, None);
    }
}

pub(crate) async fn list_lessons(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Query(query): V1Query<LessonQuery>,
) -> ApiResult<Body<Vec<HarnessLesson>>> {
    purged_if_off(&state);
    let key = crate::memory::workspace_key_off_runtime(workspace.as_str()).await;
    let persona = query.persona.filter(|persona| !persona.is_empty());
    let lessons = super::store::listed(
        &state.storage,
        &key,
        persona.as_deref(),
        crate::clock::now_ms(),
    );
    Ok(data_body(
        lessons
            .iter()
            .map(|lesson| resource(lesson, workspace.as_str()))
            .collect(),
    ))
}

pub(crate) async fn delete_lesson(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if !is_lesson_id(&id) {
        return Err(ApiError::not_found("lesson"));
    }
    let key = crate::memory::workspace_key_off_runtime(workspace.as_str()).await;
    if super::store::remove(&state.storage, &key, &id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("lesson"))
    }
}

pub(crate) async fn keep_lesson(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<Body<HarnessLesson>> {
    if !is_lesson_id(&id) {
        return Err(ApiError::not_found("lesson"));
    }
    let key = crate::memory::workspace_key_off_runtime(workspace.as_str()).await;
    super::store::confirm(&state.storage, &key, &id, crate::clock::now_ms())
        .map(|kept| data_body(resource(&kept, workspace.as_str())))
        .ok_or_else(|| ApiError::not_found("lesson"))
}

pub(crate) async fn discard_lesson(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    if !is_lesson_id(&id) {
        return Err(ApiError::not_found("lesson"));
    }
    let key = crate::memory::workspace_key_off_runtime(workspace.as_str()).await;
    if super::store::discard(&state.storage, &key, &id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("lesson"))
    }
}

pub(crate) async fn clear_lessons(
    State(state): State<AppState>,
    workspace: Workspace,
) -> ApiResult<Body<LessonsCleared>> {
    let key = crate::memory::workspace_key_off_runtime(workspace.as_str()).await;
    let removed = super::store::purge(&state.storage, Some(&key), None);
    Ok(data_body(LessonsCleared {
        removed_count: removed,
    }))
}
