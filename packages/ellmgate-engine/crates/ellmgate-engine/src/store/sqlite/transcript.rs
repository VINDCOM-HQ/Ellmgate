use std::collections::HashMap;

use ellmgate_engine_store::{
    BlockRow, MessageRow, NewBlock, NewMessage, Role, SessionOrigin, Store, Txn,
};
use serde_json::{Value, json};

use super::sessions::{new_session, session_body};
use super::{SqliteRepository, atomically};
use crate::harness_triggers::history;
use crate::id_mint::{EidKind, mint_string};
use crate::store::codec::{self, BLOCK_TOP, MESSAGE_TIME, MESSAGE_TOP, Rebuild};
use crate::store::error::{RepoError, RepoResult};
use crate::store::repository::{ForkRequest, Transcripts, Truncate, Truncated};

fn now() -> i64 {
    i64::try_from(crate::clock::now_ms()).unwrap_or(i64::MAX)
}

pub(super) fn message_record(row: &MessageRow) -> RepoResult<Value> {
    let body = codec::open(&row.body)?;
    Ok(Rebuild::new()
        .field("id", json!(row.id))
        .field("sessionId", json!(row.session_id))
        .field("role", json!(row.role.as_str()))
        .order(row.seq)
        .time("created", Some(row.created_ms))
        .finish(body, &[]))
}

pub(super) fn part_record(row: &BlockRow) -> Value {
    match codec::open(&row.body) {
        Ok(body) => Rebuild::new()
            .field("id", json!(row.id))
            .field("sessionId", json!(row.session_id))
            .field("messageId", json!(row.message_id))
            .field("type", json!(row.block_type))
            .order(row.seq)
            .finish(body, &[]),
        Err(_) => codec::unsupported_block(
            &row.id,
            &row.message_id,
            &row.session_id,
            &row.block_type,
            row.seq,
        ),
    }
}

struct MessageInput<'a> {
    session_id: &'a str,
    id: &'a str,
    role: Role,
    created_ms: i64,
    body: Vec<u8>,
}

fn message_input(info: &Value) -> RepoResult<MessageInput<'_>> {
    let role =
        Role::parse(codec::required(info, "role")?).ok_or(RepoError::InvalidRecord("role"))?;
    Ok(MessageInput {
        session_id: codec::required(info, "sessionId")?,
        id: codec::required(info, "id")?,
        role,
        created_ms: codec::time_ms(info, "created").unwrap_or_else(now),
        body: codec::seal(info, MESSAGE_TOP, MESSAGE_TIME, &[])?,
    })
}

impl MessageInput<'_> {
    fn row(&self) -> NewMessage<'_> {
        NewMessage {
            id: self.id,
            role: self.role,
            created_ms: self.created_ms,
            body: &self.body,
        }
    }
}

struct PartInput<'a> {
    message_id: &'a str,
    id: &'a str,
    block_type: &'a str,
    body: Vec<u8>,
}

fn part_input(part: &Value) -> RepoResult<PartInput<'_>> {
    Ok(PartInput {
        message_id: codec::required(part, "messageId")?,
        id: codec::required(part, "id")?,
        block_type: codec::required(part, "type")?,
        body: codec::seal(part, BLOCK_TOP, &[], &[])?,
    })
}

impl PartInput<'_> {
    fn row(&self) -> NewBlock<'_> {
        NewBlock {
            id: self.id,
            block_type: self.block_type,
            body: &self.body,
        }
    }
}

fn assemble(messages: &[MessageRow], blocks: &[BlockRow]) -> RepoResult<Vec<Value>> {
    let mut grouped: HashMap<&str, Vec<Value>> = HashMap::new();
    for block in blocks {
        grouped
            .entry(block.message_id.as_str())
            .or_default()
            .push(part_record(block));
    }
    messages
        .iter()
        .map(|message| {
            let parts = grouped.remove(message.id.as_str()).unwrap_or_default();
            Ok(json!({ "info": message_record(message)?, "parts": parts }))
        })
        .collect()
}

fn transcript_of(store: &Store, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>> {
    let messages = store.messages(workspace, session_id)?;
    let blocks = store.session_blocks(workspace, session_id)?;
    assemble(&messages, &blocks)
}

fn remapped_message_body(
    row: &MessageRow,
    id_map: &HashMap<String, String>,
) -> RepoResult<Vec<u8>> {
    let mut body = codec::open(&row.body)?;
    if row.role == Role::Assistant
        && let Some(parent) = body
            .get("parentId")
            .and_then(Value::as_str)
            .and_then(|parent| id_map.get(parent))
            .cloned()
    {
        body.insert("parentId".to_owned(), json!(parent));
    }
    if let Some(record) = body.get(history::FIELD) {
        let copied = history::forked(record, id_map);
        body.insert(history::FIELD.to_owned(), copied);
    }
    body.insert("v".to_owned(), json!(codec::BODY_VERSION));
    serde_json::to_vec(&Value::Object(body)).map_err(|_| RepoError::InvalidRecord("record"))
}

fn copy_messages(
    tx: &Txn<'_>,
    workspace: &str,
    target: &str,
    messages: &[MessageRow],
    blocks: &[BlockRow],
) -> RepoResult<()> {
    let mut id_map: HashMap<String, String> = HashMap::new();
    for message in messages {
        let new_id = mint_string(EidKind::Message);
        id_map.insert(message.id.clone(), new_id.clone());
        let body = remapped_message_body(message, &id_map)?;
        tx.append_message(
            workspace,
            target,
            NewMessage {
                id: &new_id,
                role: message.role,
                created_ms: message.created_ms,
                body: &body,
            },
        )?;
        for block in blocks.iter().filter(|block| block.message_id == message.id) {
            let block_id = mint_string(EidKind::Block);
            tx.append_block(
                workspace,
                &new_id,
                NewBlock {
                    id: &block_id,
                    block_type: &block.block_type,
                    body: &block.body,
                },
            )?;
        }
    }
    Ok(())
}

fn truncate_in(
    tx: &Txn<'_>,
    workspace: &str,
    session_id: &str,
    cut: Truncate<'_>,
) -> RepoResult<Truncated> {
    let messages = tx.messages(workspace, session_id)?;
    let keep = messages
        .iter()
        .find(|message| message.id == cut.keep_through_message)
        .or(messages.last());
    let Some(keep) = keep else {
        return Ok(Truncated::default());
    };
    let found = keep.id == cut.keep_through_message;
    let removed: Vec<String> = if found {
        messages
            .iter()
            .filter(|message| message.seq > keep.seq)
            .map(|message| message.id.clone())
            .collect()
    } else {
        Vec::new()
    };
    if found {
        tx.revert_after(workspace, session_id, keep.seq)?;
    }
    let mut parts = Vec::new();
    if let Some(part_id) = cut.drop_parts_after {
        let blocks = tx.session_blocks(workspace, session_id)?;
        let in_message: Vec<&BlockRow> = blocks
            .iter()
            .filter(|block| block.message_id == keep.id)
            .collect();
        if let Some(position) = in_message.iter().position(|block| block.id == part_id) {
            for block in &in_message[position + 1..] {
                tx.delete_block(workspace, &keep.id, &block.id)?;
                parts.push((keep.id.clone(), block.id.clone()));
            }
        }
    }
    Ok(Truncated {
        messages: removed,
        parts,
    })
}

impl Transcripts for SqliteRepository {
    fn put_message(&self, workspace: &str, info: &Value) -> RepoResult<i64> {
        let input = message_input(info)?;
        self.run("write_message", |store| {
            Ok(store
                .put_message(workspace, input.session_id, input.row())?
                .seq)
        })
    }

    fn message(&self, workspace: &str, session_id: &str, id: &str) -> RepoResult<Option<Value>> {
        self.run("read_message", |store| {
            store
                .message(workspace, session_id, id)?
                .map(|row| message_record(&row))
                .transpose()
        })
    }

    fn put_part(&self, workspace: &str, part: &Value) -> RepoResult<i64> {
        let input = part_input(part)?;
        self.run("write_block", |store| {
            Ok(store
                .put_block(workspace, input.message_id, input.row())?
                .seq)
        })
    }

    fn part(&self, workspace: &str, id: &str) -> RepoResult<Option<Value>> {
        self.run("read_block", |store| {
            Ok(store.block(workspace, id)?.map(|row| part_record(&row)))
        })
    }

    fn parts(&self, workspace: &str, message_id: &str) -> RepoResult<Vec<Value>> {
        self.run("read_block", |store| {
            Ok(store
                .blocks(workspace, message_id)?
                .iter()
                .map(part_record)
                .collect())
        })
    }

    fn transcript(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>> {
        self.run("read_message", |store| {
            transcript_of(store, workspace, session_id)
        })
    }

    fn message_infos(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>> {
        self.run("read_message", |store| {
            store
                .messages(workspace, session_id)?
                .iter()
                .map(message_record)
                .collect()
        })
    }

    fn id_in_use(&self, id: &str) -> RepoResult<bool> {
        self.run("read_message", |store| Ok(store.transcript_id_in_use(id)?))
    }

    fn remove_part(&self, workspace: &str, message_id: &str, id: &str) -> RepoResult<bool> {
        self.run("delete_block", |store| {
            Ok(store.delete_block(workspace, message_id, id)?)
        })
    }

    fn fork(&self, workspace: &str, request: ForkRequest<'_>) -> RepoResult<Vec<Value>> {
        let body = session_body(request.session)?;
        let new = new_session(workspace, request.session, SessionOrigin::Fork, &body)?;
        let target = new.id.to_owned();
        self.run("fork_session", |store| {
            atomically(store, |tx| {
                let messages = tx.messages(workspace, request.source_id)?;
                let blocks = tx.session_blocks(workspace, request.source_id)?;
                let cutoff = request.before_message.and_then(|before| {
                    messages
                        .iter()
                        .find(|message| message.id == before)
                        .map(|message| message.seq)
                });
                let kept: Vec<MessageRow> = messages
                    .into_iter()
                    .filter(|message| cutoff.is_none_or(|cutoff| message.seq < cutoff))
                    .collect();
                tx.create_session(new)?;
                copy_messages(tx, workspace, &target, &kept, &blocks)
            })?;
            transcript_of(store, workspace, &target)
        })
    }

    fn truncate(
        &self,
        workspace: &str,
        session_id: &str,
        cut: Truncate<'_>,
    ) -> RepoResult<Truncated> {
        self.run("revert_session", |store| {
            atomically(store, |tx| truncate_in(tx, workspace, session_id, cut))
        })
    }
}
