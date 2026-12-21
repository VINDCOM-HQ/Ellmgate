use ellmgate_engine_store::{LeaseState, SessionOrigin};
use serde_json::Value;

use super::error::RepoResult;

const MODIFY_ATTEMPTS: usize = 5;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Versioned {
    pub record: Value,
    pub rv: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct StoredSession {
    pub workspace: String,
    pub record: Value,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ForkRequest<'a> {
    pub source_id: &'a str,
    pub session: &'a Value,
    pub before_message: Option<&'a str>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Truncate<'a> {
    pub keep_through_message: &'a str,
    pub drop_parts_after: Option<&'a str>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Truncated {
    pub messages: Vec<String>,
    pub parts: Vec<(String, String)>,
}

pub(crate) trait SessionRecords: Send + Sync {
    fn create_session(
        &self,
        workspace: &str,
        record: &Value,
        origin: SessionOrigin,
    ) -> RepoResult<()>;
    fn session(&self, workspace: &str, id: &str) -> RepoResult<Option<Versioned>>;
    fn replace_session(
        &self,
        workspace: &str,
        id: &str,
        expected_rv: u64,
        record: &Value,
    ) -> RepoResult<u64>;
    fn sessions(&self, workspace: &str) -> RepoResult<Vec<Value>>;
    fn child_sessions(&self, workspace: &str, parent_id: &str) -> RepoResult<Vec<Value>>;
    fn all_sessions(&self) -> RepoResult<Vec<StoredSession>>;
    fn delete_session(&self, workspace: &str, id: &str) -> RepoResult<bool>;

    fn modify_session(
        &self,
        workspace: &str,
        id: &str,
        change: &mut dyn FnMut(&mut Value) -> bool,
    ) -> RepoResult<Option<Value>> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let Some(current) = self.session(workspace, id)? else {
                return Ok(None);
            };
            let mut record = current.record;
            if !change(&mut record) {
                return Ok(Some(record));
            }
            match self.replace_session(workspace, id, current.rv, &record) {
                Ok(_) => return Ok(Some(record)),
                Err(error) if error.is_conflict() && attempt < MODIFY_ATTEMPTS => {}
                Err(error) => return Err(error),
            }
        }
    }
}

pub(crate) trait Transcripts: Send + Sync {
    fn put_message(&self, workspace: &str, info: &Value) -> RepoResult<i64>;
    fn message(&self, workspace: &str, session_id: &str, id: &str) -> RepoResult<Option<Value>>;
    fn put_part(&self, workspace: &str, part: &Value) -> RepoResult<i64>;
    fn part(&self, workspace: &str, id: &str) -> RepoResult<Option<Value>>;
    fn parts(&self, workspace: &str, message_id: &str) -> RepoResult<Vec<Value>>;
    fn transcript(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>>;
    fn message_infos(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>>;
    fn id_in_use(&self, id: &str) -> RepoResult<bool>;
    fn remove_part(&self, workspace: &str, message_id: &str, id: &str) -> RepoResult<bool>;
    fn fork(&self, workspace: &str, request: ForkRequest<'_>) -> RepoResult<Vec<Value>>;
    fn truncate(
        &self,
        workspace: &str,
        session_id: &str,
        cut: Truncate<'_>,
    ) -> RepoResult<Truncated>;
}

pub(crate) trait SessionState: Send + Sync {
    fn todo(&self, workspace: &str, session_id: &str) -> RepoResult<Option<Value>>;
    fn set_todo(&self, workspace: &str, session_id: &str, todos: &Value) -> RepoResult<()>;
    fn diff(&self, workspace: &str, session_id: &str) -> RepoResult<Option<Value>>;
    fn set_diff(&self, workspace: &str, session_id: &str, diff: &Value) -> RepoResult<()>;
    fn add_checkpoint(&self, workspace: &str, checkpoint: &Value) -> RepoResult<()>;
    fn checkpoints(&self, workspace: &str, session_id: &str) -> RepoResult<Vec<Value>>;
    fn workspace_checkpoints(&self, workspace: &str) -> RepoResult<Vec<Value>>;
    fn remove_checkpoint(&self, workspace: &str, id: &str) -> RepoResult<bool>;
}

pub(crate) trait WorkspaceRecords: Send + Sync {
    fn project(&self, id: &str) -> RepoResult<Option<Value>>;
    fn projects(&self) -> RepoResult<Vec<Value>>;
    fn modify_project(
        &self,
        id: &str,
        change: &mut dyn FnMut(Option<Value>) -> Option<Value>,
    ) -> RepoResult<Option<Value>>;
    fn memory_facts(&self, workspace: &str) -> RepoResult<Vec<Value>>;
    fn memory_fact_count(&self, workspace: &str) -> RepoResult<u64>;
    fn put_memory_fact(&self, workspace: &str, fact: &Value) -> RepoResult<()>;
    fn remove_memory_fact(&self, workspace: &str, id: &str) -> RepoResult<bool>;
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct StoredLesson {
    pub persona: String,
    pub record: Value,
}

pub(crate) trait LessonRecords: Send + Sync {
    fn lessons(&self, workspace: &str, persona: Option<&str>) -> RepoResult<Vec<StoredLesson>>;
    fn put_lesson(&self, workspace: &str, persona: &str, lesson: &Value) -> RepoResult<()>;
    fn remove_lesson(&self, workspace: &str, id: &str) -> RepoResult<bool>;
    fn purge_lessons(&self, workspace: Option<&str>, persona: Option<&str>) -> RepoResult<u64>;
}

pub(crate) trait TurnLeases: Send + Sync {
    fn acquire_turn(&self, workspace: &str, session_id: &str) -> RepoResult<()>;
    fn renew_turn(&self, session_id: &str) -> RepoResult<LeaseState>;
    fn release_turn(&self, session_id: &str) -> RepoResult<bool>;
    fn request_turn_cancel(&self, workspace: &str, session_id: &str) -> RepoResult<bool>;
    fn live_turn_leases(&self) -> RepoResult<Vec<String>>;
    fn turn_lease_is_live(&self, session_id: &str) -> RepoResult<bool>;
}

pub(crate) trait Repository:
    SessionRecords + Transcripts + SessionState + WorkspaceRecords + LessonRecords + TurnLeases
{
}

impl<T> Repository for T where
    T: SessionRecords + Transcripts + SessionState + WorkspaceRecords + LessonRecords + TurnLeases
{
}
