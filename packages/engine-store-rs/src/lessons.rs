use rusqlite::params;

use crate::error::StoreResult;
use crate::records::{RecordRow, VersionedPut, constraint_as_conflict, record, target_rv};
use crate::sessions::{as_sql_rv, require_updated};
use crate::store::{Ctx, Store, validate_id};

pub const LESSON_TABLE: &str = "harness_lesson";

#[derive(Debug, Clone, Copy)]
pub struct LessonScope<'a> {
    pub workspace: &'a str,
    pub persona: &'a str,
}

#[derive(Debug)]
pub struct LessonRow {
    pub persona: String,
    pub record: RecordRow,
}

fn put_lesson(
    ctx: &Ctx<'_>,
    scope: LessonScope<'_>,
    id: &str,
    put: VersionedPut<'_>,
) -> StoreResult<u64> {
    validate_id(id)?;
    let (next, stored) = target_rv(put.expected_rv)?;
    let body = ctx.seal(LESSON_TABLE, id, next, put.body)?;
    match put.expected_rv {
        None => ctx
            .sql(ctx.conn.execute(
                "INSERT INTO harness_lesson (id, workspace, persona, updated_ms, rv, body) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
                params![id, scope.workspace, scope.persona, put.updated_ms, body],
            ))
            .map_err(constraint_as_conflict)
            .map(drop)?,
        Some(expected) => require_updated(ctx.sql(ctx.conn.execute(
            "UPDATE harness_lesson SET updated_ms = ?1, rv = ?2, body = ?3 WHERE id = ?4 AND workspace = ?5 AND persona = ?6 AND rv = ?7",
            params![
                put.updated_ms,
                stored,
                body,
                id,
                scope.workspace,
                scope.persona,
                as_sql_rv(expected)?
            ],
        ))?)?,
    }
    Ok(next)
}

fn lesson_rows(
    ctx: &Ctx<'_>,
    workspace: &str,
    persona: Option<&str>,
) -> StoreResult<Vec<LessonRow>> {
    let mut statement = ctx.sql(ctx.conn.prepare(
        "SELECT id, persona, updated_ms, rv, body FROM harness_lesson WHERE workspace = ?1 AND (?2 IS NULL OR persona = ?2) ORDER BY updated_ms DESC, id",
    ))?;
    let rows = ctx.sql(statement.query_map(params![workspace, persona], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, Vec<u8>>(4)?,
        ))
    }))?;
    rows.map(|row| {
        let (id, persona, updated_ms, rv, sealed) = ctx.sql(row)?;
        Ok(LessonRow {
            persona,
            record: record(ctx, LESSON_TABLE, id, updated_ms, rv, &sealed)?,
        })
    })
    .collect()
}

impl Store {
    pub fn put_lesson(
        &mut self,
        scope: LessonScope<'_>,
        id: &str,
        put: VersionedPut<'_>,
    ) -> StoreResult<u64> {
        self.transaction(|tx| put_lesson(&tx.0, scope, id, put))
    }

    pub fn lessons(&self, workspace: &str, persona: Option<&str>) -> StoreResult<Vec<LessonRow>> {
        self.read(|ctx| lesson_rows(ctx, workspace, persona))
    }

    pub fn lesson_count(&self, workspace: &str, persona: &str) -> StoreResult<u64> {
        self.read(|ctx| {
            let count: i64 = ctx.sql(ctx.conn.query_row(
                "SELECT COUNT(*) FROM harness_lesson WHERE workspace = ?1 AND persona = ?2",
                params![workspace, persona],
                |row| row.get(0),
            ))?;
            Ok(u64::try_from(count).unwrap_or(0))
        })
    }

    pub fn delete_lesson(&mut self, workspace: &str, id: &str) -> StoreResult<bool> {
        self.transaction(|tx| {
            let changed = tx.0.sql(tx.0.conn.execute(
                "DELETE FROM harness_lesson WHERE id = ?1 AND workspace = ?2",
                params![id, workspace],
            ))?;
            Ok(changed == 1)
        })
    }

    pub fn purge_lessons(
        &mut self,
        workspace: Option<&str>,
        persona: Option<&str>,
    ) -> StoreResult<u64> {
        self.transaction(|tx| {
            let changed = tx.0.sql(tx.0.conn.execute(
                "DELETE FROM harness_lesson WHERE (?1 IS NULL OR workspace = ?1) AND (?2 IS NULL OR persona = ?2)",
                params![workspace, persona],
            ))?;
            Ok(u64::try_from(changed).unwrap_or(0))
        })
    }
}
