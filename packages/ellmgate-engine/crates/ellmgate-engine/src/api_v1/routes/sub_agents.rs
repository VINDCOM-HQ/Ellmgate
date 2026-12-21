use std::collections::HashSet;

use axum::extract::{Path, State};
use ellmgate_engine_api::improvement::ProbeLabel;
use ellmgate_engine_api::sub_agent::SubAgentRun;
use serde_json::Value;

use super::outcome::session_in_workspace;
use super::sub_agent_status::{Facts, agent_of, ending_of, status};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::Workspace;
use crate::api_v1::map::fields::{text, time};
use crate::api_v1::map::usage::session_usage;
use crate::store::Repository;

pub(crate) const MAX_RUNS: usize = 256;
const MAX_DEPTH: usize = 8;

fn created(record: &Value) -> u64 {
    record
        .get("time")
        .and_then(|time| time.get("created"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

pub(crate) fn id_of(record: &Value) -> &str {
    record.get("id").and_then(Value::as_str).unwrap_or_default()
}

struct Walk<'a> {
    children_of: &'a dyn Fn(&str) -> Vec<Value>,
    seen: HashSet<String>,
    found: Vec<(String, Value)>,
    limit: usize,
}

impl Walk<'_> {
    fn visit(&mut self, parent: &str, depth: usize) {
        if depth >= MAX_DEPTH || self.found.len() >= self.limit {
            return;
        }
        let mut children = (self.children_of)(parent);
        children.sort_by(|a, b| (created(a), id_of(a)).cmp(&(created(b), id_of(b))));
        for child in children {
            let id = id_of(&child).to_string();
            if self.found.len() >= self.limit {
                return;
            }
            if id.is_empty() || !self.seen.insert(id.clone()) {
                continue;
            }
            self.found.push((parent.to_string(), child));
            self.visit(&id, depth + 1);
        }
    }
}

fn newest(found: Vec<(String, Value)>) -> Vec<(String, Value)> {
    if found.len() <= MAX_RUNS {
        return found;
    }
    let mut order: Vec<(u64, String)> = found
        .iter()
        .map(|(_, record)| (created(record), id_of(record).to_string()))
        .collect();
    order.sort();
    let kept: HashSet<String> = order
        .split_off(order.len() - MAX_RUNS)
        .into_iter()
        .map(|(_, id)| id)
        .collect();
    found
        .into_iter()
        .filter(|(_, record)| kept.contains(id_of(record)))
        .collect()
}

pub(crate) fn first_descendants(
    root: &str,
    children_of: &dyn Fn(&str) -> Vec<Value>,
    limit: usize,
) -> Vec<(String, Value)> {
    let mut walk = Walk {
        children_of,
        seen: HashSet::from([root.to_string()]),
        found: Vec::new(),
        limit,
    };
    walk.visit(root, 0);
    walk.found
}

pub(crate) fn descendants(
    root: &str,
    children_of: &dyn Fn(&str) -> Vec<Value>,
) -> Vec<(String, Value)> {
    newest(first_descendants(root, children_of, usize::MAX))
}

struct Live {
    busy: serde_json::Map<String, Value>,
    asking: HashSet<String>,
}

impl Live {
    fn now() -> Self {
        let pending = crate::permission::list()
            .into_iter()
            .chain(crate::question::list());
        Self {
            busy: crate::session::status_snapshot(),
            asking: pending
                .filter_map(|info| {
                    info.get("sessionId")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .collect(),
        }
    }
}

fn probe_of(session_id: &str) -> Option<ProbeLabel> {
    crate::improvement::registry::label(session_id)
        .and_then(|label| serde_json::from_value(label).ok())
}

fn run(transcript: &[Value], live: &Live, parent: &str, record: &Value) -> SubAgentRun {
    let session_id = text(record, "id");
    let facts = Facts {
        admitted: crate::delegation::running(&session_id),
        busy: live.busy.contains_key(&session_id),
        asking: live.asking.contains(&session_id),
        ending: ending_of(transcript),
        parent_busy: live.busy.contains_key(parent),
    };
    SubAgentRun {
        agent: crate::delegation::label(&session_id)
            .map(|found| found.agent)
            .filter(|agent| !agent.is_empty())
            .or_else(|| agent_of(transcript)),
        parent_id: parent.to_string(),
        title: text(record, "title"),
        status: status(&facts),
        scope: crate::delegation::stored_scope(record),
        probe: probe_of(&session_id),
        created_at: time(record, "created").unwrap_or_default(),
        usage: session_usage(record),
        session_id,
    }
}

fn children_reader<'r>(
    repository: &'r dyn Repository,
    project: &'r str,
    root: &'r str,
) -> ApiResult<impl Fn(&str) -> Vec<Value> + 'r> {
    let first = repository.child_sessions(project, root)?;
    Ok(move |id: &str| {
        if id == root {
            first.clone()
        } else {
            repository.child_sessions(project, id).unwrap_or_default()
        }
    })
}

pub(crate) fn tree_within(
    repository: &dyn Repository,
    project: &str,
    root: &str,
    limit: usize,
) -> ApiResult<Vec<(String, Value)>> {
    let children_of = children_reader(repository, project, root)?;
    Ok(first_descendants(root, &children_of, limit))
}

pub(crate) fn tree(
    repository: &dyn Repository,
    project: &str,
    root: &str,
) -> ApiResult<Vec<(String, Value)>> {
    let children_of = children_reader(repository, project, root)?;
    Ok(descendants(root, &children_of))
}

fn runs(repository: &dyn Repository, project: &str, root: &str) -> ApiResult<Vec<SubAgentRun>> {
    let found = tree(repository, project, root)?;
    let live = Live::now();
    Ok(found
        .iter()
        .map(|(parent, record)| {
            let transcript = repository
                .transcript(project, id_of(record))
                .unwrap_or_default();
            run(&transcript, &live, parent, record)
        })
        .collect())
}

pub(crate) async fn list_sub_agents(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
) -> ApiResult<Body<Vec<SubAgentRun>>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let listed = crate::blocking::spawn_blocking(move || {
        let repository = state.storage.repository()?;
        runs(repository.as_ref(), &workspace.project(), &session_id)
    })
    .await
    .map_err(|_| ApiError::new(ErrorCode::InternalError))??;
    Ok(data_body(listed))
}

#[cfg(test)]
#[path = "sub_agents_tests.rs"]
mod tests;
