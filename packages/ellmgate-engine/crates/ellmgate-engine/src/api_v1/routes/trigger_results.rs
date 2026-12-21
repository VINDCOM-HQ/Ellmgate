use std::cmp::Ordering;
use std::collections::BinaryHeap;

use axum::extract::{Path, State};
use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::harness::TriggerResult;

use super::outcome::session_in_workspace;
use super::sub_agents::{MAX_RUNS, id_of, tree_within};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::Workspace;
use crate::api_v1::map::trigger_result::trigger_result;
use crate::harness_triggers::history::{self, Stored};
use crate::harness_triggers::in_flight;
use crate::store::Repository;

pub(crate) const MAX_RESULTS: usize = 200;

struct Ranked {
    order: usize,
    result: TriggerResult,
}

impl Ranked {
    fn key(&self) -> (Timestamp, usize) {
        (self.result.created_at, self.order)
    }
}

impl PartialEq for Ranked {
    fn eq(&self, other: &Self) -> bool {
        self.key() == other.key()
    }
}

impl Eq for Ranked {}

impl PartialOrd for Ranked {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Ranked {
    fn cmp(&self, other: &Self) -> Ordering {
        other.key().cmp(&self.key())
    }
}

#[derive(Default)]
pub(crate) struct Newest {
    kept: BinaryHeap<Ranked>,
    offered: usize,
}

impl Newest {
    pub(crate) fn offer(&mut self, result: TriggerResult) {
        self.kept.push(Ranked {
            order: self.offered,
            result,
        });
        self.offered += 1;
        if self.kept.len() > MAX_RESULTS {
            self.kept.pop();
        }
    }

    pub(crate) fn oldest_first(self) -> Vec<TriggerResult> {
        self.kept
            .into_sorted_vec()
            .into_iter()
            .rev()
            .map(|ranked| ranked.result)
            .collect()
    }
}

pub(crate) struct Listing<'c> {
    conversation: &'c str,
    newest: Newest,
    unsaved: Vec<(String, Stored)>,
}

impl<'c> Listing<'c> {
    pub(crate) fn new(conversation: &'c str, held: Vec<(String, Stored)>) -> Self {
        Self {
            conversation,
            newest: Newest::default(),
            unsaved: held,
        }
    }

    pub(crate) fn add_stored(&mut self, found: &Stored) {
        if let Some(saved) = found.result_id() {
            self.unsaved.retain(|(held_id, _)| held_id != saved);
        }
        if let Some(result) = trigger_result(found, self.conversation) {
            self.newest.offer(result);
        }
    }

    pub(crate) fn finish(mut self) -> Vec<TriggerResult> {
        for (_, found) in std::mem::take(&mut self.unsaved) {
            if let Some(result) = trigger_result(&found, self.conversation) {
                self.newest.offer(result);
            }
        }
        self.newest.oldest_first()
    }
}

fn conversation_of(repository: &dyn Repository, project: &str, session_id: &str) -> String {
    repository
        .session(project, session_id)
        .ok()
        .flatten()
        .and_then(|found| crate::delegation::stored_root(&found.record, session_id))
        .or_else(|| crate::delegation::label(session_id).map(|found| found.root_session_id))
        .unwrap_or_else(|| session_id.to_string())
}

fn sessions_of(
    repository: &dyn Repository,
    project: &str,
    session_id: &str,
) -> ApiResult<Vec<String>> {
    let below = tree_within(repository, project, session_id, MAX_RUNS)?;
    Ok(std::iter::once(session_id.to_string())
        .chain(below.iter().map(|(_, record)| id_of(record).to_string()))
        .collect())
}

fn results(
    repository: &dyn Repository,
    project: &str,
    session_id: &str,
) -> ApiResult<Vec<TriggerResult>> {
    let conversation = conversation_of(repository, project, session_id);
    let sessions = sessions_of(repository, project, session_id)?;
    let held = sessions.iter().flat_map(|id| in_flight::held(id)).collect();
    let mut listing = Listing::new(&conversation, held);
    for (position, id) in sessions.iter().enumerate() {
        let infos = match repository.message_infos(project, id) {
            Ok(infos) => infos,
            Err(error) if position == 0 => return Err(error.into()),
            Err(_) => continue,
        };
        for found in history::from_infos(&infos) {
            listing.add_stored(&found);
        }
    }
    Ok(listing.finish())
}

pub(crate) async fn list_trigger_results(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
) -> ApiResult<Body<Vec<TriggerResult>>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let listed = crate::blocking::spawn_blocking(move || {
        let repository = state.storage.repository()?;
        results(repository.as_ref(), &workspace.project(), &session_id)
    })
    .await
    .map_err(|_| ApiError::new(ErrorCode::InternalError))??;
    Ok(data_body(listed))
}

#[cfg(test)]
#[path = "trigger_results_tests.rs"]
mod tests;
