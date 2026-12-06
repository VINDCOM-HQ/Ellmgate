use rusqlite::{OptionalExtension, Row, params};
use zeroize::Zeroizing;

use crate::error::{StoreError, StoreResult};
use crate::store::{Ctx, Store, Txn, validate_id};

pub const SESSION_TABLE: &str = "session";
pub const MESSAGE_TABLE: &str = "message";
pub const BLOCK_TABLE: &str = "block";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionOrigin {
    Local,
    Fork,
    Child,
}

impl SessionOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Fork => "fork",
            Self::Child => "child",
        }
    }

    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "local" => Some(Self::Local),
            "fork" => Some(Self::Fork),
            "child" => Some(Self::Child),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    User,
    Assistant,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "user" => Some(Self::User),
            "assistant" => Some(Self::Assistant),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct NewSession<'a> {
    pub id: &'a str,
    pub workspace_id: &'a str,
    pub parent_id: Option<&'a str>,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub origin: SessionOrigin,
    pub body: &'a [u8],
}

#[derive(Debug, Clone, Copy)]
pub struct SessionUpdate<'a> {
    pub expected_rv: u64,
    pub updated_ms: i64,
    pub archived_ms: Option<i64>,
    pub body: &'a [u8],
}

#[derive(Debug)]
pub struct SessionRow {
    pub id: String,
    pub workspace_id: String,
    pub parent_id: Option<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub archived_ms: Option<i64>,
    pub origin: SessionOrigin,
    pub next_seq: i64,
    pub rv: u64,
    pub body: Zeroizing<Vec<u8>>,
}

pub(crate) fn to_rv(ctx: &Ctx<'_>, table: &str, value: i64) -> StoreResult<u64> {
    u64::try_from(value).map_err(|_| ctx.fault.latch(Some(table)))
}

pub(crate) fn next_rv(expected: u64) -> StoreResult<(u64, i64)> {
    let next = expected
        .checked_add(1)
        .ok_or(StoreError::InvalidInput("row version overflow"))?;
    let stored =
        i64::try_from(next).map_err(|_| StoreError::InvalidInput("row version overflow"))?;
    Ok((next, stored))
}

pub(crate) fn as_sql_rv(rv: u64) -> StoreResult<i64> {
    i64::try_from(rv).map_err(|_| StoreError::Conflict)
}

pub(crate) fn require_updated(changed: usize) -> StoreResult<()> {
    if changed == 1 {
        Ok(())
    } else {
        Err(StoreError::Conflict)
    }
}

const SESSION_COLUMNS: &str =
    "id, workspace_id, parent_id, created_ms, updated_ms, archived_ms, origin, next_seq, rv, body";

struct RawSession {
    id: String,
    workspace_id: String,
    parent_id: Option<String>,
    created_ms: i64,
    updated_ms: i64,
    archived_ms: Option<i64>,
    origin: String,
    next_seq: i64,
    rv: i64,
    body: Vec<u8>,
}

fn raw_session(row: &Row<'_>) -> rusqlite::Result<RawSession> {
    Ok(RawSession {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        parent_id: row.get(2)?,
        created_ms: row.get(3)?,
        updated_ms: row.get(4)?,
        archived_ms: row.get(5)?,
        origin: row.get(6)?,
        next_seq: row.get(7)?,
        rv: row.get(8)?,
        body: row.get(9)?,
    })
}

fn decode_session(ctx: &Ctx<'_>, raw: RawSession) -> StoreResult<SessionRow> {
    let origin =
        SessionOrigin::parse(&raw.origin).ok_or_else(|| ctx.fault.latch(Some(SESSION_TABLE)))?;
    let body = ctx.open(SESSION_TABLE, &raw.id, raw.rv, &raw.body)?;
    Ok(SessionRow {
        rv: to_rv(ctx, SESSION_TABLE, raw.rv)?,
        id: raw.id,
        workspace_id: raw.workspace_id,
        parent_id: raw.parent_id,
        created_ms: raw.created_ms,
        updated_ms: raw.updated_ms,
        archived_ms: raw.archived_ms,
        origin,
        next_seq: raw.next_seq,
        body,
    })
}

pub(crate) fn session_exists(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
) -> StoreResult<bool> {
    ctx.sql(
        ctx.conn
            .query_row(
                "SELECT 1 FROM session WHERE id = ?1 AND workspace_id = ?2",
                params![session_id, workspace_id],
                |_| Ok(()),
            )
            .optional(),
    )
    .map(|found| found.is_some())
}

pub(crate) fn require_session(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
) -> StoreResult<()> {
    if session_exists(ctx, workspace_id, session_id)? {
        Ok(())
    } else {
        Err(StoreError::NotFound)
    }
}

fn read_session(ctx: &Ctx<'_>, workspace_id: &str, id: &str) -> StoreResult<Option<SessionRow>> {
    let raw = ctx.sql(
        ctx.conn
            .query_row(
                &format!(
                    "SELECT {SESSION_COLUMNS} FROM session WHERE id = ?1 AND workspace_id = ?2"
                ),
                params![id, workspace_id],
                raw_session,
            )
            .optional(),
    )?;
    raw.map(|raw| decode_session(ctx, raw)).transpose()
}

fn query_sessions(
    ctx: &Ctx<'_>,
    filter: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> StoreResult<Vec<SessionRow>> {
    let mut statement = ctx.sql(
        ctx.conn
            .prepare(&format!("SELECT {SESSION_COLUMNS} FROM session {filter}")),
    )?;
    let rows = ctx.sql(statement.query_map(bind, raw_session))?;
    rows.map(|raw| decode_session(ctx, ctx.sql(raw)?)).collect()
}

fn insert_session(ctx: &Ctx<'_>, new: NewSession<'_>) -> StoreResult<u64> {
    validate_id(new.id)?;
    validate_id(new.workspace_id)?;
    if let Some(parent) = new.parent_id {
        validate_id(parent)?;
    }
    let body = ctx.seal(SESSION_TABLE, new.id, 1, new.body)?;
    ctx.sql(ctx.conn.execute(
        "INSERT INTO session (id, workspace_id, parent_id, created_ms, updated_ms, origin, next_seq, rv, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 1, ?7)",
        params![new.id, new.workspace_id, new.parent_id, new.created_ms, new.updated_ms.max(new.created_ms), new.origin.as_str(), body],
    ))?;
    Ok(1)
}

fn write_session(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    id: &str,
    update: SessionUpdate<'_>,
) -> StoreResult<u64> {
    let (next, stored) = next_rv(update.expected_rv)?;
    let expected = as_sql_rv(update.expected_rv)?;
    require_session(ctx, workspace_id, id)?;
    let body = ctx.seal(SESSION_TABLE, id, next, update.body)?;
    let changed = ctx.sql(ctx.conn.execute(
        "UPDATE session SET updated_ms = ?1, archived_ms = ?2, rv = ?3, body = ?4 WHERE id = ?5 AND workspace_id = ?6 AND rv = ?7",
        params![update.updated_ms, update.archived_ms, stored, body, id, workspace_id, expected],
    ))?;
    require_updated(changed)?;
    Ok(next)
}

fn remove_session(ctx: &Ctx<'_>, workspace_id: &str, id: &str) -> StoreResult<bool> {
    let changed = ctx.sql(ctx.conn.execute(
        "DELETE FROM session WHERE id = ?1 AND workspace_id = ?2",
        params![id, workspace_id],
    ))?;
    Ok(changed == 1)
}

impl Txn<'_> {
    pub fn create_session(&self, new: NewSession<'_>) -> StoreResult<u64> {
        insert_session(&self.0, new)
    }

    pub fn session(&self, workspace_id: &str, id: &str) -> StoreResult<Option<SessionRow>> {
        read_session(&self.0, workspace_id, id)
    }

    pub fn update_session(
        &self,
        workspace_id: &str,
        id: &str,
        update: SessionUpdate<'_>,
    ) -> StoreResult<u64> {
        write_session(&self.0, workspace_id, id, update)
    }

    pub fn delete_session(&self, workspace_id: &str, id: &str) -> StoreResult<bool> {
        remove_session(&self.0, workspace_id, id)
    }
}

impl Store {
    pub fn create_session(&mut self, new: NewSession<'_>) -> StoreResult<u64> {
        self.transaction(|tx| tx.create_session(new))
    }

    pub fn session(&self, workspace_id: &str, id: &str) -> StoreResult<Option<SessionRow>> {
        self.read(|ctx| read_session(ctx, workspace_id, id))
    }

    pub fn list_sessions(&self, workspace_id: &str, limit: u32) -> StoreResult<Vec<SessionRow>> {
        self.read(|ctx| {
            query_sessions(
                ctx,
                "WHERE workspace_id = ?1 ORDER BY updated_ms DESC, id DESC LIMIT ?2",
                &[&workspace_id, &limit],
            )
        })
    }

    pub fn child_sessions(
        &self,
        workspace_id: &str,
        parent_id: &str,
    ) -> StoreResult<Vec<SessionRow>> {
        self.read(|ctx| {
            query_sessions(
                ctx,
                "WHERE workspace_id = ?1 AND parent_id = ?2 ORDER BY created_ms, id",
                &[&workspace_id, &parent_id],
            )
        })
    }

    pub fn all_sessions(&self) -> StoreResult<Vec<SessionRow>> {
        self.read(|ctx| query_sessions(ctx, "ORDER BY workspace_id, created_ms, id", &[]))
    }

    pub fn update_session(
        &mut self,
        workspace_id: &str,
        id: &str,
        update: SessionUpdate<'_>,
    ) -> StoreResult<u64> {
        self.transaction(|tx| tx.update_session(workspace_id, id, update))
    }

    pub fn delete_session(&mut self, workspace_id: &str, id: &str) -> StoreResult<bool> {
        let deleted = self.transaction(|tx| tx.delete_session(workspace_id, id))?;
        if deleted {
            self.checkpoint_wal()?;
        }
        Ok(deleted)
    }
}
