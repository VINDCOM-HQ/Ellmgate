use ellmgate_engine_store::{LessonRow, LessonScope, VersionedPut};
use serde_json::{Value, json};

use super::SqliteRepository;
use crate::store::codec::{self, ID_ONLY, Rebuild};
use crate::store::error::RepoResult;
use crate::store::repository::{LessonRecords, StoredLesson};

fn stored(row: &LessonRow) -> RepoResult<StoredLesson> {
    let body = codec::open(&row.record.body)?;
    Ok(StoredLesson {
        persona: row.persona.clone(),
        record: Rebuild::new()
            .field("id", json!(row.record.id))
            .finish(body, &[]),
    })
}

fn now() -> i64 {
    i64::try_from(crate::clock::now_ms()).unwrap_or(i64::MAX)
}

impl LessonRecords for SqliteRepository {
    fn lessons(&self, workspace: &str, persona: Option<&str>) -> RepoResult<Vec<StoredLesson>> {
        self.run("read_lesson", |store| {
            store
                .lessons(workspace, persona)?
                .iter()
                .map(stored)
                .collect()
        })
    }

    fn put_lesson(&self, workspace: &str, persona: &str, lesson: &Value) -> RepoResult<()> {
        let id = codec::required(lesson, "id")?;
        let body = codec::seal(lesson, ID_ONLY, &[], &[])?;
        let updated_ms = codec::number_ms(lesson, "updatedAt").unwrap_or_else(now);
        let scope = LessonScope { workspace, persona };
        self.run("write_lesson", |store| {
            let expected_rv = store
                .lessons(workspace, Some(persona))?
                .into_iter()
                .find(|row| row.record.id == id)
                .map(|row| row.record.rv);
            store.put_lesson(
                scope,
                id,
                VersionedPut {
                    expected_rv,
                    updated_ms,
                    body: &body,
                },
            )?;
            Ok(())
        })
    }

    fn remove_lesson(&self, workspace: &str, id: &str) -> RepoResult<bool> {
        self.run("delete_lesson", |store| {
            Ok(store.delete_lesson(workspace, id)?)
        })
    }

    fn purge_lessons(&self, workspace: Option<&str>, persona: Option<&str>) -> RepoResult<u64> {
        self.run("delete_lesson", |store| {
            Ok(store.purge_lessons(workspace, persona)?)
        })
    }
}
