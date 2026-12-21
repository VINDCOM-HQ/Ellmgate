use rusqlite::{OptionalExtension, params};
use zeroize::Zeroizing;

use crate::error::{StoreError, StoreResult};
use crate::sessions::{as_sql_rv, next_rv, require_updated, session_exists, to_rv};
use crate::store::{Ctx, Store, Txn, validate_id};

pub const WORKSPACE_TABLE: &str = "workspace";
pub const CHECKPOINT_TABLE: &str = "checkpoint";
pub const SESSION_STATE_TABLE: &str = "session_state";
pub const MEMORY_FACT_TABLE: &str = "memory_fact";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionStateKind {
    Todo,
    Diff,
}

impl SessionStateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Diff => "diff",
        }
    }
}

#[derive(Debug)]
pub struct RecordRow {
    pub id: String,
    pub updated_ms: i64,
    pub rv: u64,
    pub body: Zeroizing<Vec<u8>>,
}

#[derive(Debug, Clone, Copy)]
pub struct NewCheckpoint<'a> {
    pub id: &'a str,
    pub session_id: &'a str,
    pub message_id: &'a str,
    pub created_ms: i64,
    pub body: &'a [u8],
}

#[derive(Debug)]
pub struct CheckpointRow {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub created_ms: i64,
    pub rv: u64,
    pub body: Zeroizing<Vec<u8>>,
}

#[derive(Debug, Clone, Copy)]
pub struct VersionedPut<'a> {
    pub expected_rv: Option<u64>,
    pub updated_ms: i64,
    pub body: &'a [u8],
}

pub fn session_state_row_id(session_id: &str, kind: SessionStateKind) -> String {
    format!("{session_id}/{}", kind.as_str())
}

pub(crate) fn constraint_as_conflict(error: StoreError) -> StoreError {
    match error {
        StoreError::Constraint => StoreError::Conflict,
        other => other,
    }
}

pub(crate) fn target_rv(expected: Option<u64>) -> StoreResult<(u64, i64)> {
    match expected {
        None => Ok((1, 1)),
        Some(rv) => next_rv(rv),
    }
}

pub(crate) fn record(
    ctx: &Ctx<'_>,
    table: &str,
    id: String,
    updated_ms: i64,
    rv: i64,
    sealed: &[u8],
) -> StoreResult<RecordRow> {
    let body = ctx.open(table, &id, rv, sealed)?;
    Ok(RecordRow {
        rv: to_rv(ctx, table, rv)?,
        id,
        updated_ms,
        body,
    })
}

fn put_workspace(ctx: &Ctx<'_>, id: &str, put: VersionedPut<'_>) -> StoreResult<u64> {
    validate_id(id)?;
    let (next, stored) = target_rv(put.expected_rv)?;
    let body = ctx.seal(WORKSPACE_TABLE, id, next, put.body)?;
    match put.expected_rv {
        None => ctx
            .sql(ctx.conn.execute(
                "INSERT INTO workspace (id, updated_ms, rv, body) VALUES (?1, ?2, 1, ?3)",
                params![id, put.updated_ms, body],
            ))
            .map_err(constraint_as_conflict)
            .map(drop)?,
        Some(expected) => require_updated(ctx.sql(ctx.conn.execute(
            "UPDATE workspace SET updated_ms = ?1, rv = ?2, body = ?3 WHERE id = ?4 AND rv = ?5",
            params![put.updated_ms, stored, body, id, as_sql_rv(expected)?],
        ))?)?,
    }
    Ok(next)
}

fn read_workspace(ctx: &Ctx<'_>, id: &str) -> StoreResult<Option<RecordRow>> {
    let raw: Option<(i64, i64, Vec<u8>)> = ctx.sql(
        ctx.conn
            .query_row(
                "SELECT updated_ms, rv, body FROM workspace WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional(),
    )?;
    raw.map(|(updated_ms, rv, sealed)| {
        record(ctx, WORKSPACE_TABLE, id.to_owned(), updated_ms, rv, &sealed)
    })
    .transpose()
}

fn insert_checkpoint(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    new: NewCheckpoint<'_>,
) -> StoreResult<u64> {
    validate_id(new.id)?;
    validate_id(new.message_id)?;
    if !session_exists(ctx, workspace_id, new.session_id)? {
        return Err(StoreError::NotFound);
    }
    let body = ctx.seal(CHECKPOINT_TABLE, new.id, 1, new.body)?;
    ctx.sql(ctx.conn.execute(
        "INSERT INTO checkpoint (id, session_id, message_id, created_ms, rv, body) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
        params![new.id, new.session_id, new.message_id, new.created_ms, body],
    ))?;
    Ok(1)
}

fn query_checkpoints(
    ctx: &Ctx<'_>,
    filter: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> StoreResult<Vec<CheckpointRow>> {
    let mut statement = ctx.sql(ctx.conn.prepare(&format!(
        "SELECT c.id, c.session_id, c.message_id, c.created_ms, c.rv, c.body FROM checkpoint c JOIN session s ON s.id = c.session_id {filter}"
    )))?;
    let rows = ctx.sql(statement.query_map(bind, |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, Vec<u8>>(5)?,
        ))
    }))?;
    rows.map(|row| {
        let (id, session_id, message_id, created_ms, rv, sealed) = ctx.sql(row)?;
        let body = ctx.open(CHECKPOINT_TABLE, &id, rv, &sealed)?;
        Ok(CheckpointRow {
            rv: to_rv(ctx, CHECKPOINT_TABLE, rv)?,
            id,
            session_id,
            message_id,
            created_ms,
            body,
        })
    })
    .collect()
}

fn write_session_state(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    kind: SessionStateKind,
    expected_rv: Option<u64>,
    body: &[u8],
) -> StoreResult<u64> {
    let (next, stored) = target_rv(expected_rv)?;
    let row_id = session_state_row_id(session_id, kind);
    if !session_exists(ctx, workspace_id, session_id)? {
        return Err(StoreError::NotFound);
    }
    let sealed = ctx.seal(SESSION_STATE_TABLE, &row_id, next, body)?;
    match expected_rv {
        None => ctx
            .sql(ctx.conn.execute(
                "INSERT INTO session_state (session_id, kind, rv, body) VALUES (?1, ?2, 1, ?3)",
                params![session_id, kind.as_str(), sealed],
            ))
            .map_err(constraint_as_conflict)
            .map(drop)?,
        Some(expected) => require_updated(ctx.sql(ctx.conn.execute(
            "UPDATE session_state SET rv = ?1, body = ?2 WHERE session_id = ?3 AND kind = ?4 AND rv = ?5",
            params![stored, sealed, session_id, kind.as_str(), as_sql_rv(expected)?],
        ))?)?,
    }
    Ok(next)
}

fn read_session_state(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    kind: SessionStateKind,
) -> StoreResult<Option<RecordRow>> {
    let row_id = session_state_row_id(session_id, kind);
    let raw: Option<(i64, Vec<u8>)> = ctx.sql(
        ctx.conn
            .query_row(
                "SELECT st.rv, st.body FROM session_state st JOIN session s ON s.id = st.session_id WHERE st.session_id = ?1 AND st.kind = ?2 AND s.workspace_id = ?3",
                params![session_id, kind.as_str(), workspace_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional(),
    )?;
    raw.map(|(rv, sealed)| record(ctx, SESSION_STATE_TABLE, row_id.clone(), 0, rv, &sealed))
        .transpose()
}

fn put_memory_fact(
    ctx: &Ctx<'_>,
    workspace: &str,
    id: &str,
    put: VersionedPut<'_>,
) -> StoreResult<u64> {
    validate_id(id)?;
    let (next, stored) = target_rv(put.expected_rv)?;
    let body = ctx.seal(MEMORY_FACT_TABLE, id, next, put.body)?;
    match put.expected_rv {
        None => ctx
            .sql(ctx.conn.execute(
                "INSERT INTO memory_fact (id, workspace, updated_ms, rv, body) VALUES (?1, ?2, ?3, 1, ?4)",
                params![id, workspace, put.updated_ms, body],
            ))
            .map_err(constraint_as_conflict)
            .map(drop)?,
        Some(expected) => require_updated(ctx.sql(ctx.conn.execute(
            "UPDATE memory_fact SET updated_ms = ?1, rv = ?2, body = ?3 WHERE id = ?4 AND workspace = ?5 AND rv = ?6",
            params![put.updated_ms, stored, body, id, workspace, as_sql_rv(expected)?],
        ))?)?,
    }
    Ok(next)
}

fn record_rows(
    ctx: &Ctx<'_>,
    table: &str,
    sql: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> StoreResult<Vec<RecordRow>> {
    let mut statement = ctx.sql(ctx.conn.prepare(sql))?;
    let rows = ctx.sql(statement.query_map(bind, |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, Vec<u8>>(3)?,
        ))
    }))?;
    rows.map(|row| {
        let (id, updated_ms, rv, sealed) = ctx.sql(row)?;
        record(ctx, table, id, updated_ms, rv, &sealed)
    })
    .collect()
}

impl Txn<'_> {
    pub fn add_checkpoint(&self, workspace_id: &str, new: NewCheckpoint<'_>) -> StoreResult<u64> {
        insert_checkpoint(&self.0, workspace_id, new)
    }

    pub fn put_session_state(
        &self,
        workspace_id: &str,
        session_id: &str,
        kind: SessionStateKind,
        expected_rv: Option<u64>,
        body: &[u8],
    ) -> StoreResult<u64> {
        write_session_state(&self.0, workspace_id, session_id, kind, expected_rv, body)
    }

    pub fn session_state(
        &self,
        workspace_id: &str,
        session_id: &str,
        kind: SessionStateKind,
    ) -> StoreResult<Option<RecordRow>> {
        read_session_state(&self.0, workspace_id, session_id, kind)
    }

    pub fn put_workspace(&self, id: &str, put: VersionedPut<'_>) -> StoreResult<u64> {
        put_workspace(&self.0, id, put)
    }

    pub fn workspace(&self, id: &str) -> StoreResult<Option<RecordRow>> {
        read_workspace(&self.0, id)
    }
}

impl Store {
    pub fn put_workspace(&mut self, id: &str, put: VersionedPut<'_>) -> StoreResult<u64> {
        self.transaction(|tx| tx.put_workspace(id, put))
    }

    pub fn workspace(&self, id: &str) -> StoreResult<Option<RecordRow>> {
        self.read(|ctx| read_workspace(ctx, id))
    }

    pub fn workspaces(&self) -> StoreResult<Vec<RecordRow>> {
        self.read(|ctx| {
            record_rows(
                ctx,
                WORKSPACE_TABLE,
                "SELECT id, updated_ms, rv, body FROM workspace ORDER BY id",
                &[],
            )
        })
    }

    pub fn add_checkpoint(
        &mut self,
        workspace_id: &str,
        new: NewCheckpoint<'_>,
    ) -> StoreResult<u64> {
        self.transaction(|tx| tx.add_checkpoint(workspace_id, new))
    }

    pub fn checkpoints(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> StoreResult<Vec<CheckpointRow>> {
        self.read(|ctx| {
            query_checkpoints(
                ctx,
                "WHERE c.session_id = ?1 AND s.workspace_id = ?2 ORDER BY c.created_ms, c.id",
                &[&session_id, &workspace_id],
            )
        })
    }

    pub fn workspace_checkpoints(&self, workspace_id: &str) -> StoreResult<Vec<CheckpointRow>> {
        self.read(|ctx| {
            query_checkpoints(
                ctx,
                "WHERE s.workspace_id = ?1 ORDER BY c.created_ms, c.id",
                &[&workspace_id],
            )
        })
    }

    pub fn delete_checkpoint(&mut self, workspace_id: &str, id: &str) -> StoreResult<bool> {
        self.transaction(|tx| {
            let changed = tx.0.sql(tx.0.conn.execute(
                "DELETE FROM checkpoint WHERE id = ?1 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?2)",
                params![id, workspace_id],
            ))?;
            Ok(changed == 1)
        })
    }

    pub fn put_session_state(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        kind: SessionStateKind,
        expected_rv: Option<u64>,
        body: &[u8],
    ) -> StoreResult<u64> {
        self.transaction(|tx| {
            tx.put_session_state(workspace_id, session_id, kind, expected_rv, body)
        })
    }

    pub fn replace_session_state(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        kind: SessionStateKind,
        body: &[u8],
    ) -> StoreResult<u64> {
        self.transaction(|tx| {
            let current = tx.session_state(workspace_id, session_id, kind)?;
            tx.put_session_state(
                workspace_id,
                session_id,
                kind,
                current.map(|row| row.rv),
                body,
            )
        })
    }

    pub fn session_state(
        &self,
        workspace_id: &str,
        session_id: &str,
        kind: SessionStateKind,
    ) -> StoreResult<Option<RecordRow>> {
        self.read(|ctx| read_session_state(ctx, workspace_id, session_id, kind))
    }

    pub fn put_memory_fact(
        &mut self,
        workspace: &str,
        id: &str,
        put: VersionedPut<'_>,
    ) -> StoreResult<u64> {
        self.transaction(|tx| put_memory_fact(&tx.0, workspace, id, put))
    }

    pub fn memory_facts(&self, workspace: &str) -> StoreResult<Vec<RecordRow>> {
        self.read(|ctx| {
            record_rows(
                ctx,
                MEMORY_FACT_TABLE,
                "SELECT id, updated_ms, rv, body FROM memory_fact WHERE workspace = ?1 ORDER BY updated_ms DESC, id",
                &[&workspace],
            )
        })
    }

    pub fn memory_fact_count(&self, workspace: &str) -> StoreResult<u64> {
        self.read(|ctx| {
            let count: i64 = ctx.sql(ctx.conn.query_row(
                "SELECT COUNT(*) FROM memory_fact WHERE workspace = ?1",
                params![workspace],
                |row| row.get(0),
            ))?;
            Ok(u64::try_from(count).unwrap_or(0))
        })
    }

    pub fn delete_memory_fact(&mut self, workspace: &str, id: &str) -> StoreResult<bool> {
        self.transaction(|tx| {
            let changed = tx.0.sql(tx.0.conn.execute(
                "DELETE FROM memory_fact WHERE id = ?1 AND workspace = ?2",
                params![id, workspace],
            ))?;
            Ok(changed == 1)
        })
    }
}
