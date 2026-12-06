use rusqlite::{OptionalExtension, Row, params};
use zeroize::Zeroizing;

use crate::error::{StoreError, StoreResult};
use crate::sessions::{
    BLOCK_TABLE, MESSAGE_TABLE, Role, as_sql_rv, next_rv, require_session, require_updated, to_rv,
};
use crate::store::{Ctx, Store, Txn, validate_id};

pub const MAX_BLOCK_TYPE_LEN: usize = 64;

#[derive(Debug, Clone, Copy)]
pub struct NewMessage<'a> {
    pub id: &'a str,
    pub role: Role,
    pub created_ms: i64,
    pub body: &'a [u8],
}

#[derive(Debug)]
pub struct MessageRow {
    pub id: String,
    pub session_id: String,
    pub seq: i64,
    pub role: Role,
    pub created_ms: i64,
    pub rv: u64,
    pub body: Zeroizing<Vec<u8>>,
}

#[derive(Debug, Clone, Copy)]
pub struct NewBlock<'a> {
    pub id: &'a str,
    pub block_type: &'a str,
    pub body: &'a [u8],
}

#[derive(Debug)]
pub struct BlockRow {
    pub id: String,
    pub message_id: String,
    pub session_id: String,
    pub seq: i64,
    pub block_type: String,
    pub rv: u64,
    pub body: Zeroizing<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Appended {
    pub seq: i64,
    pub rv: u64,
}

const MESSAGE_COLUMNS: &str = "m.id, m.session_id, m.seq, m.role, m.created_ms, m.rv, m.body";
const BLOCK_COLUMNS: &str = "b.id, b.message_id, b.session_id, b.seq, b.type, b.rv, b.body";

type RawMessage = (String, String, i64, String, i64, i64, Vec<u8>);
type RawBlock = (String, String, String, i64, String, i64, Vec<u8>);

fn raw_message(row: &Row<'_>) -> rusqlite::Result<RawMessage> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn raw_block(row: &Row<'_>) -> rusqlite::Result<RawBlock> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn decode_message(ctx: &Ctx<'_>, raw: RawMessage) -> StoreResult<MessageRow> {
    let (id, session_id, seq, role, created_ms, rv, sealed) = raw;
    let role = Role::parse(&role).ok_or_else(|| ctx.fault.latch(Some(MESSAGE_TABLE)))?;
    let body = ctx.open(MESSAGE_TABLE, &id, rv, &sealed)?;
    Ok(MessageRow {
        rv: to_rv(ctx, MESSAGE_TABLE, rv)?,
        id,
        session_id,
        seq,
        role,
        created_ms,
        body,
    })
}

fn decode_block(ctx: &Ctx<'_>, raw: RawBlock) -> StoreResult<BlockRow> {
    let (id, message_id, session_id, seq, block_type, rv, sealed) = raw;
    let body = ctx.open(BLOCK_TABLE, &id, rv, &sealed)?;
    Ok(BlockRow {
        rv: to_rv(ctx, BLOCK_TABLE, rv)?,
        id,
        message_id,
        session_id,
        seq,
        block_type,
        body,
    })
}

fn validate_block_type(block_type: &str) -> StoreResult<()> {
    if block_type.is_empty() || block_type.len() > MAX_BLOCK_TYPE_LEN {
        return Err(StoreError::InvalidInput(
            "block type must be 1 to 64 characters",
        ));
    }
    Ok(())
}

fn query_messages(
    ctx: &Ctx<'_>,
    filter: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> StoreResult<Vec<MessageRow>> {
    let mut statement = ctx.sql(ctx.conn.prepare(&format!(
        "SELECT {MESSAGE_COLUMNS} FROM message m JOIN session s ON s.id = m.session_id {filter}"
    )))?;
    let rows = ctx.sql(statement.query_map(bind, raw_message))?;
    rows.map(|raw| decode_message(ctx, ctx.sql(raw)?)).collect()
}

fn query_blocks(
    ctx: &Ctx<'_>,
    filter: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> StoreResult<Vec<BlockRow>> {
    let mut statement = ctx.sql(ctx.conn.prepare(&format!(
        "SELECT {BLOCK_COLUMNS} FROM block b JOIN message m ON m.id = b.message_id JOIN session s ON s.id = b.session_id {filter}"
    )))?;
    let rows = ctx.sql(statement.query_map(bind, raw_block))?;
    rows.map(|raw| decode_block(ctx, ctx.sql(raw)?)).collect()
}

fn read_message(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    id: &str,
) -> StoreResult<Option<MessageRow>> {
    let raw = ctx.sql(
        ctx.conn
            .query_row(
                &format!(
                    "SELECT {MESSAGE_COLUMNS} FROM message m JOIN session s ON s.id = m.session_id WHERE m.id = ?1 AND m.session_id = ?2 AND s.workspace_id = ?3"
                ),
                params![id, session_id, workspace_id],
                raw_message,
            )
            .optional(),
    )?;
    raw.map(|raw| decode_message(ctx, raw)).transpose()
}

fn read_block(ctx: &Ctx<'_>, workspace_id: &str, id: &str) -> StoreResult<Option<BlockRow>> {
    let raw = ctx.sql(
        ctx.conn
            .query_row(
                &format!(
                    "SELECT {BLOCK_COLUMNS} FROM block b JOIN message m ON m.id = b.message_id JOIN session s ON s.id = b.session_id WHERE b.id = ?1 AND s.workspace_id = ?2"
                ),
                params![id, workspace_id],
                raw_block,
            )
            .optional(),
    )?;
    raw.map(|raw| decode_block(ctx, raw)).transpose()
}

fn insert_message(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    new: NewMessage<'_>,
) -> StoreResult<Appended> {
    validate_id(new.id)?;
    let seq: i64 = ctx
        .sql(
            ctx.conn
                .query_row(
                    "SELECT next_seq FROM session WHERE id = ?1 AND workspace_id = ?2",
                    params![session_id, workspace_id],
                    |row| row.get(0),
                )
                .optional(),
        )?
        .ok_or(StoreError::NotFound)?;
    ctx.sql(ctx.conn.execute(
        "UPDATE session SET next_seq = next_seq + 1, updated_ms = MAX(updated_ms, ?1) WHERE id = ?2",
        params![new.created_ms, session_id],
    ))?;
    let body = ctx.seal(MESSAGE_TABLE, new.id, 1, new.body)?;
    ctx.sql(ctx.conn.execute(
        "INSERT INTO message (id, session_id, seq, role, created_ms, next_block, rv, body) VALUES (?1, ?2, ?3, ?4, ?5, 1, 1, ?6)",
        params![new.id, session_id, seq, new.role.as_str(), new.created_ms, body],
    ))?;
    Ok(Appended { seq, rv: 1 })
}

fn message_version(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    id: &str,
) -> StoreResult<Option<(i64, i64)>> {
    ctx.sql(
        ctx.conn
            .query_row(
                "SELECT m.seq, m.rv FROM message m JOIN session s ON s.id = m.session_id WHERE m.id = ?1 AND m.session_id = ?2 AND s.workspace_id = ?3",
                params![id, session_id, workspace_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional(),
    )
}

fn overwrite_message(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    id: &str,
    expected_rv: u64,
    body: &[u8],
) -> StoreResult<u64> {
    let (next, stored) = next_rv(expected_rv)?;
    let expected = as_sql_rv(expected_rv)?;
    let sealed = ctx.seal(MESSAGE_TABLE, id, next, body)?;
    let changed = ctx.sql(ctx.conn.execute(
        "UPDATE message SET rv = ?1, body = ?2 WHERE id = ?3 AND rv = ?4 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?5)",
        params![stored, sealed, id, expected, workspace_id],
    ))?;
    require_updated(changed)?;
    Ok(next)
}

fn put_message(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    new: NewMessage<'_>,
) -> StoreResult<Appended> {
    match message_version(ctx, workspace_id, session_id, new.id)? {
        None => insert_message(ctx, workspace_id, session_id, new),
        Some((seq, rv)) => {
            let rv = to_rv(ctx, MESSAGE_TABLE, rv)?;
            let rv = overwrite_message(ctx, workspace_id, new.id, rv, new.body)?;
            Ok(Appended { seq, rv })
        }
    }
}

fn block_owner(ctx: &Ctx<'_>, workspace_id: &str, message_id: &str) -> StoreResult<(i64, String)> {
    ctx.sql(
        ctx.conn
            .query_row(
                "SELECT m.next_block, m.session_id FROM message m JOIN session s ON s.id = m.session_id WHERE m.id = ?1 AND s.workspace_id = ?2",
                params![message_id, workspace_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional(),
    )?
    .ok_or(StoreError::NotFound)
}

fn insert_block(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    message_id: &str,
    new: NewBlock<'_>,
) -> StoreResult<Appended> {
    validate_id(new.id)?;
    validate_block_type(new.block_type)?;
    let (seq, session_id) = block_owner(ctx, workspace_id, message_id)?;
    ctx.sql(ctx.conn.execute(
        "UPDATE message SET next_block = next_block + 1 WHERE id = ?1",
        params![message_id],
    ))?;
    let body = ctx.seal(BLOCK_TABLE, new.id, 1, new.body)?;
    ctx.sql(ctx.conn.execute(
        "INSERT INTO block (id, message_id, session_id, seq, type, rv, body) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)",
        params![new.id, message_id, session_id, seq, new.block_type, body],
    ))?;
    Ok(Appended { seq, rv: 1 })
}

fn overwrite_block(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    id: &str,
    expected_rv: u64,
    block_type: Option<&str>,
    body: &[u8],
) -> StoreResult<u64> {
    let (next, stored) = next_rv(expected_rv)?;
    let expected = as_sql_rv(expected_rv)?;
    if let Some(block_type) = block_type {
        validate_block_type(block_type)?;
    }
    let sealed = ctx.seal(BLOCK_TABLE, id, next, body)?;
    let changed = ctx.sql(ctx.conn.execute(
        "UPDATE block SET rv = ?1, body = ?2, type = COALESCE(?3, type) WHERE id = ?4 AND rv = ?5 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?6)",
        params![stored, sealed, block_type, id, expected, workspace_id],
    ))?;
    require_updated(changed)?;
    Ok(next)
}

fn put_block(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    message_id: &str,
    new: NewBlock<'_>,
) -> StoreResult<Appended> {
    let current: Option<(String, i64, i64)> = ctx.sql(
        ctx.conn
            .query_row(
                "SELECT b.message_id, b.seq, b.rv FROM block b JOIN session s ON s.id = b.session_id WHERE b.id = ?1 AND s.workspace_id = ?2",
                params![new.id, workspace_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional(),
    )?;
    match current {
        None => insert_block(ctx, workspace_id, message_id, new),
        Some((owner, _, _)) if owner != message_id => Err(StoreError::Conflict),
        Some((_, seq, rv)) => {
            let rv = to_rv(ctx, BLOCK_TABLE, rv)?;
            let rv = overwrite_block(
                ctx,
                workspace_id,
                new.id,
                rv,
                Some(new.block_type),
                new.body,
            )?;
            Ok(Appended { seq, rv })
        }
    }
}

fn remove_message(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    id: &str,
) -> StoreResult<bool> {
    let changed = ctx.sql(ctx.conn.execute(
        "DELETE FROM message WHERE id = ?1 AND session_id = ?2 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?3)",
        params![id, session_id, workspace_id],
    ))?;
    Ok(changed == 1)
}

fn remove_block(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    message_id: &str,
    id: &str,
) -> StoreResult<bool> {
    let changed = ctx.sql(ctx.conn.execute(
        "DELETE FROM block WHERE id = ?1 AND message_id = ?2 AND session_id IN (SELECT id FROM session WHERE workspace_id = ?3)",
        params![id, message_id, workspace_id],
    ))?;
    Ok(changed == 1)
}

fn messages_after(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
    keep_through_seq: i64,
) -> StoreResult<usize> {
    require_session(ctx, workspace_id, session_id)?;
    ctx.sql(ctx.conn.execute(
        "DELETE FROM message WHERE session_id = ?1 AND seq > ?2",
        params![session_id, keep_through_seq],
    ))
}

impl Txn<'_> {
    pub fn append_message(
        &self,
        workspace_id: &str,
        session_id: &str,
        new: NewMessage<'_>,
    ) -> StoreResult<Appended> {
        insert_message(&self.0, workspace_id, session_id, new)
    }

    pub fn put_message(
        &self,
        workspace_id: &str,
        session_id: &str,
        new: NewMessage<'_>,
    ) -> StoreResult<Appended> {
        put_message(&self.0, workspace_id, session_id, new)
    }

    pub fn append_block(
        &self,
        workspace_id: &str,
        message_id: &str,
        new: NewBlock<'_>,
    ) -> StoreResult<Appended> {
        insert_block(&self.0, workspace_id, message_id, new)
    }

    pub fn put_block(
        &self,
        workspace_id: &str,
        message_id: &str,
        new: NewBlock<'_>,
    ) -> StoreResult<Appended> {
        put_block(&self.0, workspace_id, message_id, new)
    }

    pub fn delete_message(
        &self,
        workspace_id: &str,
        session_id: &str,
        id: &str,
    ) -> StoreResult<bool> {
        remove_message(&self.0, workspace_id, session_id, id)
    }

    pub fn delete_block(
        &self,
        workspace_id: &str,
        message_id: &str,
        id: &str,
    ) -> StoreResult<bool> {
        remove_block(&self.0, workspace_id, message_id, id)
    }

    pub fn revert_after(
        &self,
        workspace_id: &str,
        session_id: &str,
        keep_through_seq: i64,
    ) -> StoreResult<usize> {
        messages_after(&self.0, workspace_id, session_id, keep_through_seq)
    }

    pub fn messages(&self, workspace_id: &str, session_id: &str) -> StoreResult<Vec<MessageRow>> {
        session_messages(&self.0, workspace_id, session_id)
    }

    pub fn session_blocks(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> StoreResult<Vec<BlockRow>> {
        blocks_of_session(&self.0, workspace_id, session_id)
    }
}

fn session_messages(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
) -> StoreResult<Vec<MessageRow>> {
    query_messages(
        ctx,
        "WHERE m.session_id = ?1 AND s.workspace_id = ?2 ORDER BY m.seq",
        &[&session_id, &workspace_id],
    )
}

fn blocks_of_session(
    ctx: &Ctx<'_>,
    workspace_id: &str,
    session_id: &str,
) -> StoreResult<Vec<BlockRow>> {
    query_blocks(
        ctx,
        "WHERE b.session_id = ?1 AND s.workspace_id = ?2 ORDER BY m.seq, b.seq",
        &[&session_id, &workspace_id],
    )
}

impl Store {
    pub fn append_message(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        new: NewMessage<'_>,
    ) -> StoreResult<Appended> {
        self.transaction(|tx| tx.append_message(workspace_id, session_id, new))
    }

    pub fn put_message(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        new: NewMessage<'_>,
    ) -> StoreResult<Appended> {
        self.transaction(|tx| tx.put_message(workspace_id, session_id, new))
    }

    pub fn update_message(
        &mut self,
        workspace_id: &str,
        id: &str,
        expected_rv: u64,
        body: &[u8],
    ) -> StoreResult<u64> {
        self.transaction(|tx| overwrite_message(&tx.0, workspace_id, id, expected_rv, body))
    }

    pub fn message(
        &self,
        workspace_id: &str,
        session_id: &str,
        id: &str,
    ) -> StoreResult<Option<MessageRow>> {
        self.read(|ctx| read_message(ctx, workspace_id, session_id, id))
    }

    pub fn messages(&self, workspace_id: &str, session_id: &str) -> StoreResult<Vec<MessageRow>> {
        self.read(|ctx| session_messages(ctx, workspace_id, session_id))
    }

    pub fn workspace_messages(&self, workspace_id: &str) -> StoreResult<Vec<MessageRow>> {
        self.read(|ctx| {
            query_messages(
                ctx,
                "WHERE s.workspace_id = ?1 ORDER BY s.updated_ms DESC, s.id, m.seq",
                &[&workspace_id],
            )
        })
    }

    pub fn delete_message(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        id: &str,
    ) -> StoreResult<bool> {
        self.transaction(|tx| tx.delete_message(workspace_id, session_id, id))
    }

    pub fn append_block(
        &mut self,
        workspace_id: &str,
        message_id: &str,
        new: NewBlock<'_>,
    ) -> StoreResult<Appended> {
        self.transaction(|tx| tx.append_block(workspace_id, message_id, new))
    }

    pub fn put_block(
        &mut self,
        workspace_id: &str,
        message_id: &str,
        new: NewBlock<'_>,
    ) -> StoreResult<Appended> {
        self.transaction(|tx| tx.put_block(workspace_id, message_id, new))
    }

    pub fn update_block(
        &mut self,
        workspace_id: &str,
        id: &str,
        expected_rv: u64,
        body: &[u8],
    ) -> StoreResult<u64> {
        self.transaction(|tx| overwrite_block(&tx.0, workspace_id, id, expected_rv, None, body))
    }

    pub fn transcript_id_in_use(&self, id: &str) -> StoreResult<bool> {
        self.read(|ctx| {
            ctx.sql(
                ctx.conn
                    .query_row(
                        "SELECT 1 FROM message WHERE id = ?1 UNION ALL SELECT 1 FROM block WHERE id = ?1 LIMIT 1",
                        params![id],
                        |_| Ok(()),
                    )
                    .optional(),
            )
            .map(|found| found.is_some())
        })
    }

    pub fn block(&self, workspace_id: &str, id: &str) -> StoreResult<Option<BlockRow>> {
        self.read(|ctx| read_block(ctx, workspace_id, id))
    }

    pub fn blocks(&self, workspace_id: &str, message_id: &str) -> StoreResult<Vec<BlockRow>> {
        self.read(|ctx| {
            query_blocks(
                ctx,
                "WHERE b.message_id = ?1 AND s.workspace_id = ?2 ORDER BY b.seq",
                &[&message_id, &workspace_id],
            )
        })
    }

    pub fn session_blocks(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> StoreResult<Vec<BlockRow>> {
        self.read(|ctx| blocks_of_session(ctx, workspace_id, session_id))
    }

    pub fn delete_block(
        &mut self,
        workspace_id: &str,
        message_id: &str,
        id: &str,
    ) -> StoreResult<bool> {
        self.transaction(|tx| tx.delete_block(workspace_id, message_id, id))
    }

    pub fn revert_after(
        &mut self,
        workspace_id: &str,
        session_id: &str,
        keep_through_seq: i64,
    ) -> StoreResult<usize> {
        self.transaction(|tx| tx.revert_after(workspace_id, session_id, keep_through_seq))
    }
}
