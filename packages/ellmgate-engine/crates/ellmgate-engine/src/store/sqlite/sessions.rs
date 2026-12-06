use ellmgate_engine_store::{NewSession, SessionOrigin, SessionRow, SessionUpdate};
use serde_json::{Value, json};

use super::SqliteRepository;
use crate::store::codec::{self, Rebuild, SESSION_TIME, SESSION_TOP};
use crate::store::error::RepoResult;
use crate::store::repository::{SessionRecords, StoredSession, Versioned};

const LIST_LIMIT: u32 = u32::MAX;

pub(super) fn session_record(row: &SessionRow) -> RepoResult<Value> {
    let body = codec::open(&row.body)?;
    Ok(Rebuild::new()
        .field("id", json!(row.id))
        .field("projectId", json!(row.workspace_id))
        .optional(
            "parentId",
            row.parent_id.as_ref().map(|parent| json!(parent)),
        )
        .time("created", Some(row.created_ms))
        .time("updated", Some(row.updated_ms))
        .time("archived", row.archived_ms)
        .finish(body, &[]))
}

pub(super) fn new_session<'a>(
    workspace: &'a str,
    record: &'a Value,
    origin: SessionOrigin,
    body: &'a [u8],
) -> RepoResult<NewSession<'a>> {
    Ok(NewSession {
        id: codec::required(record, "id")?,
        workspace_id: workspace,
        parent_id: codec::text(record, "parentId"),
        created_ms: codec::time_ms(record, "created").unwrap_or_else(now),
        updated_ms: codec::time_ms(record, "updated")
            .or_else(|| codec::time_ms(record, "created"))
            .unwrap_or_else(now),
        origin,
        body,
    })
}

pub(super) fn session_body(record: &Value) -> RepoResult<Vec<u8>> {
    codec::seal(record, SESSION_TOP, SESSION_TIME, &[])
}

fn now() -> i64 {
    i64::try_from(crate::clock::now_ms()).unwrap_or(i64::MAX)
}

fn records(rows: Vec<SessionRow>) -> RepoResult<Vec<Value>> {
    rows.iter().map(session_record).collect()
}

impl SessionRecords for SqliteRepository {
    fn create_session(
        &self,
        workspace: &str,
        record: &Value,
        origin: SessionOrigin,
    ) -> RepoResult<()> {
        let body = session_body(record)?;
        let new = new_session(workspace, record, origin, &body)?;
        self.run("create_session", |store| {
            store.create_session(new)?;
            Ok(())
        })
    }

    fn session(&self, workspace: &str, id: &str) -> RepoResult<Option<Versioned>> {
        self.run("read_session", |store| {
            store
                .session(workspace, id)?
                .map(|row| {
                    Ok(Versioned {
                        record: session_record(&row)?,
                        rv: row.rv,
                    })
                })
                .transpose()
        })
    }

    fn replace_session(
        &self,
        workspace: &str,
        id: &str,
        expected_rv: u64,
        record: &Value,
    ) -> RepoResult<u64> {
        let body = session_body(record)?;
        let update = SessionUpdate {
            expected_rv,
            updated_ms: codec::time_ms(record, "updated").unwrap_or_else(now),
            archived_ms: codec::time_ms(record, "archived"),
            body: &body,
        };
        self.run("write_session", |store| {
            Ok(store.update_session(workspace, id, update)?)
        })
    }

    fn sessions(&self, workspace: &str) -> RepoResult<Vec<Value>> {
        self.run("list_sessions", |store| {
            records(store.list_sessions(workspace, LIST_LIMIT)?)
        })
    }

    fn child_sessions(&self, workspace: &str, parent_id: &str) -> RepoResult<Vec<Value>> {
        self.run("list_sessions", |store| {
            records(store.child_sessions(workspace, parent_id)?)
        })
    }

    fn all_sessions(&self) -> RepoResult<Vec<StoredSession>> {
        self.run("list_sessions", |store| {
            store
                .all_sessions()?
                .iter()
                .map(|row| {
                    Ok(StoredSession {
                        workspace: row.workspace_id.clone(),
                        record: session_record(row)?,
                    })
                })
                .collect()
        })
    }

    fn delete_session(&self, workspace: &str, id: &str) -> RepoResult<bool> {
        self.run("delete_session", |store| {
            Ok(store.delete_session(workspace, id)?)
        })
    }
}
