use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use ellmgate_engine_api::common::Page;
use ellmgate_engine_api::memory::{
    MemoryDigestEntry, MemoryFact, MemoryStatus, RecallMemoriesRequest, RecalledMemory,
};
use serde::Deserialize;
use serde_json::Value;

use super::{
    digest, excluded_halls, forget, is_enabled, recall, strip_fact, suggested_halls, visible_facts,
    workspace_key_off_runtime,
};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Json, V1Query, Workspace};
use crate::api_v1::map::resources::memory_fact;
use crate::api_v1::page_size::PageSize;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HallQuery {
    hall: Option<String>,
    cursor: Option<String>,
    limit: Option<usize>,
}

const DEFAULT_MEMORY_PAGE: usize = 100;
const MAX_MEMORY_PAGE: usize = 500;

fn halls() -> Vec<String> {
    suggested_halls()
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn page_limit(raw: Option<usize>) -> ApiResult<usize> {
    PageSize::new(DEFAULT_MEMORY_PAGE, MAX_MEMORY_PAGE).of(raw)
}

pub(crate) async fn list_memories(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Query(query): V1Query<HallQuery>,
) -> ApiResult<Json<Page<MemoryFact>>> {
    let cursor = crate::session::Cursor::decode(query.cursor.as_deref())?;
    let limit = page_limit(query.limit)?;
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let excluded = is_enabled(&config)
        .then(|| excluded_halls(&config))
        .flatten();
    let facts = match excluded {
        Some(excluded) => {
            let key = workspace_key_off_runtime(workspace.as_str()).await;
            let hall = query.hall.filter(|hall| !hall.is_empty());
            visible_facts(&state.storage, &key, hall.as_deref(), &excluded)
        }
        None => Vec::new(),
    };
    let (items, next_cursor) = crate::session::page(facts, cursor, limit);
    Ok(Json(Page {
        data: items
            .iter()
            .map(|fact| memory_fact(&strip_fact(fact)))
            .collect(),
        next_cursor,
    }))
}

pub(crate) async fn get_memory_status(
    State(state): State<AppState>,
    workspace: Workspace,
) -> Body<MemoryStatus> {
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let enabled = is_enabled(&config);
    let total = match enabled.then(|| excluded_halls(&config)).flatten() {
        Some(excluded) => {
            let key = workspace_key_off_runtime(workspace.as_str()).await;
            visible_facts(&state.storage, &key, None, &excluded).len()
        }
        None => 0,
    };
    data_body(MemoryStatus {
        enabled,
        total_count: u64::try_from(total).unwrap_or(u64::MAX),
        suggested_halls: halls(),
    })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DigestQuery {
    max_tokens: Option<i64>,
}

pub(crate) async fn get_memory_digest(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Query(query): V1Query<DigestQuery>,
) -> Body<Vec<MemoryDigestEntry>> {
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let excluded = is_enabled(&config)
        .then(|| excluded_halls(&config))
        .flatten();
    let Some(excluded) = excluded else {
        return data_body(Vec::new());
    };
    let key = workspace_key_off_runtime(workspace.as_str()).await;
    let entries = digest(
        &state.storage,
        &key,
        query.max_tokens.unwrap_or(200),
        &excluded,
    );
    data_body(
        entries
            .iter()
            .map(|entry| MemoryDigestEntry {
                hall: entry
                    .get("hall")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                text: entry
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            })
            .collect(),
    )
}

pub(crate) async fn recall_memories(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Json(request): V1Json<RecallMemoriesRequest>,
) -> Body<Vec<RecalledMemory>> {
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let excluded = is_enabled(&config)
        .then(|| excluded_halls(&config))
        .flatten();
    let Some(excluded) = excluded else {
        return data_body(Vec::new());
    };
    let key = workspace_key_off_runtime(workspace.as_str()).await;
    let results = recall(
        &state.storage,
        &key,
        &request.query,
        request.halls.as_deref(),
        request.limit.map(i64::from),
        &excluded,
    );
    data_body(
        results
            .into_iter()
            .map(|(fact, score)| RecalledMemory {
                fact: memory_fact(&strip_fact(&fact)),
                score,
            })
            .collect(),
    )
}

pub(crate) async fn forget_memory(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let config = crate::config_get::config_get_internal(workspace.as_str());
    if !is_enabled(&config) {
        return Err(ApiError::new(ErrorCode::MemoryDisabled));
    }
    let key = workspace_key_off_runtime(workspace.as_str()).await;
    if forget(&state.storage, &key, &id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("memory"))
    }
}
