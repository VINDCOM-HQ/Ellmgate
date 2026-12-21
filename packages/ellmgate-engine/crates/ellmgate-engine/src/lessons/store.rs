use std::cmp::Ordering;

use serde_json::Value;

use super::record::{Lesson, LessonRejection, LessonStatus};
use crate::storage::Storage;

fn parsed(record: Value) -> Option<Lesson> {
    serde_json::from_value(record).ok()
}

fn stored_lessons(storage: &Storage, workspace: &str, persona: Option<&str>) -> Vec<Lesson> {
    crate::session::repository(storage, "read_lesson")
        .and_then(|repository| repository.lessons(workspace, persona).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|stored| parsed(stored.record))
        .collect()
}

pub(crate) fn remove(storage: &Storage, workspace: &str, id: &str) -> bool {
    crate::session::repository(storage, "delete_lesson")
        .and_then(|repository| repository.remove_lesson(workspace, id).ok())
        .unwrap_or(false)
}

pub(crate) fn listed(
    storage: &Storage,
    workspace: &str,
    persona: Option<&str>,
    now: u64,
) -> Vec<Lesson> {
    let (expired, live): (Vec<Lesson>, Vec<Lesson>) = stored_lessons(storage, workspace, persona)
        .into_iter()
        .partition(|lesson| lesson.expired(now));
    for lesson in &expired {
        remove(storage, workspace, &lesson.id);
    }
    live
}

pub(crate) fn purge(storage: &Storage, workspace: Option<&str>, persona: Option<&str>) -> u64 {
    crate::session::repository(storage, "delete_lesson")
        .and_then(|repository| repository.purge_lessons(workspace, persona).ok())
        .unwrap_or(0)
}

pub(crate) fn write(storage: &Storage, lesson: &Lesson) -> Result<(), LessonRejection> {
    let record = serde_json::to_value(lesson).map_err(|_| LessonRejection::Storage)?;
    storage
        .repository()
        .and_then(|repository| repository.put_lesson(&lesson.workspace, &lesson.persona, &record))
        .map_err(|_| LessonRejection::Storage)
}

fn eviction_rank(left: &Lesson, right: &Lesson) -> Ordering {
    right
        .retired
        .cmp(&left.retired)
        .then_with(|| left.balance().cmp(&right.balance()))
        .then_with(|| left.created_at.cmp(&right.created_at))
        .then_with(|| left.id.cmp(&right.id))
}

pub(crate) fn evictions(kept: &[Lesson], max_kept: u32) -> Vec<String> {
    let limit = usize::try_from(max_kept).unwrap_or(usize::MAX);
    let excess = (kept.len() + 1).saturating_sub(limit);
    let mut ranked: Vec<&Lesson> = kept.iter().collect();
    ranked.sort_by(|left, right| eviction_rank(left, right));
    ranked
        .into_iter()
        .take(excess)
        .map(|lesson| lesson.id.clone())
        .collect()
}

pub(crate) fn save(
    storage: &Storage,
    lesson: &Lesson,
    max_kept: u32,
) -> Result<(), LessonRejection> {
    if max_kept == 0 {
        return Err(LessonRejection::Disabled);
    }
    let kept = listed(
        storage,
        &lesson.workspace,
        Some(&lesson.persona),
        crate::clock::now_ms(),
    );
    for id in evictions(&kept, max_kept) {
        remove(storage, &lesson.workspace, &id);
    }
    write(storage, lesson)
}

fn pending(storage: &Storage, workspace: &str, id: &str, now: u64) -> Option<Lesson> {
    listed(storage, workspace, None, now)
        .into_iter()
        .find(|lesson| lesson.id == id && lesson.status == LessonStatus::Pending)
}

pub(crate) fn confirm(storage: &Storage, workspace: &str, id: &str, now: u64) -> Option<Lesson> {
    let found = pending(storage, workspace, id, now)?;
    let kept = Lesson {
        status: LessonStatus::Kept,
        kept_at: Some(now),
        updated_at: now,
        ..found
    };
    write(storage, &kept).ok().map(|()| kept)
}

pub(crate) fn discard(storage: &Storage, workspace: &str, id: &str) -> bool {
    pending(storage, workspace, id, crate::clock::now_ms()).is_some()
        && remove(storage, workspace, id)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
