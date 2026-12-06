use ellmgate_engine_store::{
    CheckpointRow, NewCheckpoint, RecordRow, SessionStateKind, VersionedPut,
};
use serde_json::{Value, json};

use super::SqliteRepository;
use crate::store::codec::{
    self, CHECKPOINT_RENAMES, CHECKPOINT_TIME, CHECKPOINT_TOP, ID_ONLY, Rebuild,
};
use crate::store::error::{RepoError, RepoResult};
use crate::store::repository::{SessionState, WorkspaceRecords};

const MODIFY_ATTEMPTS: usize = 5;
const ITEMS_FIELD: &str = "items";

fn now() -> i64 {
    i64::try_from(crate::clock::now_ms()).unwrap_or(i64::MAX)
}

fn items_body(items: &Value) -> RepoResult<Vec<u8>> {
    serde_json::to_vec(&json!({ "v": codec::BODY_VERSION, ITEMS_FIELD: items }))
        .map_err(|_| RepoError::InvalidRecord("record"))
}

fn items(row: &RecordRow) -> RepoResult<Value> {
    let mut body = codec::open(&row.body)?;
    Ok(body.remove(ITEMS_FIELD).unwrap_or(Value::Array(Vec::new())))
}

fn id_record(row: &RecordRow) -> RepoResult<Value> {
    let body = codec::open(&row.body)?;
    Ok(Rebuild::new().field("id", json!(row.id)).finish(body, &[]))
}

fn checkpoint_record(row: &CheckpointRow) -> RepoResult<Value> {
    let body = codec::open(&row.body)?;
    Ok(Rebuild::new()
        .field("id", json!(row.id))
        .field("sessionId", json!(row.session_id))
        .field("messageId", json!(row.message_id))
        .time("created", Some(row.created_ms))
        .finish(body, CHECKPOINT_RENAMES))
}

impl SqliteRepository {
    fn read_state(
        &self,
        workspace: &str,
        session_id: &str,
        kind: SessionStateKind,
    ) -> RepoResult<Option<Value>> {
        self.run("read_session_state", |store| {
            store
                .session_state(workspace, session_id, kind)?
                .map(|row| items(&row))
                .transpose()
        })
    }

    fn write_state(
        &self,
        workspace: &str,
        session_id: &str,
        kind: SessionStateKind,
        value: &Value,
    ) -> RepoResult<()> {
        let body = items_body(value)?;
        self.run("write_session_state", |store| {
            store.replace_session_state(workspace, session_id, kind, &body)?;
            Ok(())
        })
    }
}

impl SessionState for SqliteRepository {
    fn todo(&self, workspace: &str, session_id: &str) -> RepoResult<Option<Value>> {
        self.read_state(workspace, session_id, SessionStateKind::Todo)
    }

    fn set_todo(&self, workspace: &str, session_id: &str, todos: &Value) -> RepoResult<()> {
        self.write_state(workspace, session_id, SessionStateKind::Todo, todos)
    }

    fn diff(&self, workspace: &str, session_id: &str) -> RepoResult<Option<Value>> {
        self.read_state(workspace, session_id, SessionStateKind::Diff)
    }

    fn set_diff(&self, workspace: &str, session_id: &str, diff: &Value) -> RepoResult<()> {
        self.write_state(workspace, session_id, SessionStateKind::Diff, diff)
    }

    fn add_checkpoint(&self, workspace: &str, checkpoint: &Value) -> RepoResult<()> {
        let body = codec::seal(
            checkpoint,
            CHECKPOINT_TOP,
            CHECKPOINT_TIME,
            CHECKPOINT_RENAMES,
        )?;
        let new = NewCheckpoint {
            id: codec::required(checkpoint, "id")?,
            session_id: codec::required(checkpoint, "sessionId")?,
            message_id: codec::required(checkpoint, "messageId")?,
            created_ms: codec::time_ms(checkpoint, "created").unwrap_or_else(now),
            body: &body,
        };
        self.run("write_checkpoint", |store| {
            store.add_checkpoint(workspace, new)?;
            Ok(())
        })
    }

    fn checkpoints(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>> {
        self.run("read_checkpoint", |store| {
            store
                .checkpoints(workspace, session_id)?
                .iter()
                .map(checkpoint_record)
                .collect()
        })
    }

    fn workspace_checkpoints(&self, workspace: &str) -> RepoResult<Vec<Value>> {
        self.run("read_checkpoint", |store| {
            store
                .workspace_checkpoints(workspace)?
                .iter()
                .map(checkpoint_record)
                .collect()
        })
    }

    fn remove_checkpoint(&self, workspace: &str, id: &str) -> RepoResult<bool> {
        self.run("delete_checkpoint", |store| {
            Ok(store.delete_checkpoint(workspace, id)?)
        })
    }
}

impl WorkspaceRecords for SqliteRepository {
    fn project(&self, id: &str) -> RepoResult<Option<Value>> {
        self.run("read_workspace", |store| {
            store.workspace(id)?.map(|row| id_record(&row)).transpose()
        })
    }

    fn projects(&self) -> RepoResult<Vec<Value>> {
        self.run("read_workspace", |store| {
            store.workspaces()?.iter().map(id_record).collect()
        })
    }

    fn modify_project(
        &self,
        id: &str,
        change: &mut dyn FnMut(Option<Value>) -> Option<Value>,
    ) -> RepoResult<Option<Value>> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let current = self.run("read_workspace", |store| Ok(store.workspace(id)?))?;
            let expected_rv = current.as_ref().map(|row| row.rv);
            let record = current.as_ref().map(id_record).transpose()?;
            let Some(next) = change(record.clone()) else {
                return Ok(record);
            };
            let body = codec::seal(&next, ID_ONLY, &[], &[])?;
            let put = VersionedPut {
                expected_rv,
                updated_ms: now(),
                body: &body,
            };
            match self.run("write_workspace", |store| Ok(store.put_workspace(id, put)?)) {
                Ok(_) => return Ok(Some(next)),
                Err(error) if error.is_conflict() && attempt < MODIFY_ATTEMPTS => {}
                Err(error) => return Err(error),
            }
        }
    }

    fn memory_facts(&self, workspace: &str) -> RepoResult<Vec<Value>> {
        self.run("read_memory_fact", |store| {
            store
                .memory_facts(workspace)?
                .iter()
                .map(id_record)
                .collect()
        })
    }

    fn memory_fact_count(&self, workspace: &str) -> RepoResult<u64> {
        self.run("read_memory_fact", |store| {
            Ok(store.memory_fact_count(workspace)?)
        })
    }

    fn put_memory_fact(&self, workspace: &str, fact: &Value) -> RepoResult<()> {
        let id = codec::required(fact, "id")?;
        let body = codec::seal(fact, ID_ONLY, &[], &[])?;
        let updated_ms = codec::number_ms(fact, "updatedAt").unwrap_or_else(now);
        self.run("write_memory_fact", |store| {
            let expected_rv = store
                .memory_facts(workspace)?
                .into_iter()
                .find(|row| row.id == id)
                .map(|row| row.rv);
            store.put_memory_fact(
                workspace,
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

    fn remove_memory_fact(&self, workspace: &str, id: &str) -> RepoResult<bool> {
        self.run("delete_memory_fact", |store| {
            Ok(store.delete_memory_fact(workspace, id)?)
        })
    }
}
