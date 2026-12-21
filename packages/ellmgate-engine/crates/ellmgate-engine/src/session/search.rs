use std::path::Path;

use axum::{Json, extract::State};
use ellmgate_engine_api::session::{
    AgentSession, SessionSearchHit, SessionSearchMatch, SessionSearchPage, SessionSearchRequest,
};
use regex::{Regex, RegexBuilder};
use serde_json::Value;

use super::{Cursor, page};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::extract::{V1Json, Workspace};
use crate::api_v1::map::session as map;

const SESSIONS_PER_PAGE: usize = 24;
const QUERY_LIMIT: usize = 256;
const EXCERPT_CONTEXT: usize = 48;
const EXCERPT_LENGTH: usize = 168;

pub(crate) async fn search_sessions(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Json(request): V1Json<SessionSearchRequest>,
) -> ApiResult<Json<SessionSearchPage>> {
    let query = request.query.trim();
    if query.is_empty() || query.chars().count() > QUERY_LIMIT {
        return Err(ApiError::invalid_request(
            "query",
            "Enter between 1 and 256 characters",
        ));
    }

    let matcher = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .size_limit(1 << 20)
        .build()
        .map_err(|_| ApiError::invalid_request("query", "The search text is too complex"))?;
    let cursor = Cursor::decode(request.cursor.as_deref())?;
    crate::blocking::spawn_blocking(move || {
        search_page(&state, &workspace, cursor, &matcher, request.archived)
    })
    .await
    .map_err(|_| ApiError::new(ErrorCode::InternalError))?
    .map(Json)
}

fn matches_path(left: &str, right: &str) -> bool {
    !left.is_empty() && Path::new(left) == Path::new(right)
}

fn scoped_to(session: &AgentSession, workspace: &str, linked: &[String], archived: bool) -> bool {
    session.parent_id.is_none()
        && session.archived_at.is_some() == archived
        && (matches_path(&session.workspace_path, workspace)
            || linked
                .iter()
                .any(|path| matches_path(&session.workspace_path, path)))
}

fn search_page(
    state: &AppState,
    workspace: &Workspace,
    cursor: Cursor,
    matcher: &Regex,
    archived: bool,
) -> ApiResult<SessionSearchPage> {
    let store = state.storage.repository()?;
    let project_id = workspace.project();
    let root = workspace.as_str();
    let linked = if project_id != "global"
        && store
            .project(&project_id)?
            .and_then(|record| {
                record
                    .get("worktree")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .is_some_and(|primary| matches_path(&primary, root))
    {
        crate::projects::worktree_paths(state, root)?
    } else {
        Vec::new()
    };
    let mut sessions: Vec<_> = store
        .sessions(&project_id)?
        .iter()
        .map(map::session)
        .filter(|session| scoped_to(session, root, &linked, archived))
        .collect();
    sessions.sort_unstable_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| right.id.cmp(&left.id))
    });

    let (candidates, next_cursor) = page(sessions, cursor, SESSIONS_PER_PAGE);
    let mut data = Vec::with_capacity(candidates.len());
    for session in candidates {
        let transcript = store.transcript(&project_id, &session.id)?;
        let rewind = session
            .rewind
            .as_ref()
            .map(|rewind| rewind.message_id.as_str());
        let text_match = transcript_match(&transcript, rewind, matcher);
        if text_match.is_some() || matcher.is_match(&session.title) {
            data.push(SessionSearchHit {
                session,
                text_match,
            });
        }
    }
    Ok(SessionSearchPage { data, next_cursor })
}

fn transcript_match(
    entries: &[Value],
    rewind: Option<&str>,
    matcher: &Regex,
) -> Option<SessionSearchMatch> {
    entries
        .iter()
        .take_while(|entry| {
            rewind.is_none_or(|id| entry.pointer("/info/id").and_then(Value::as_str) != Some(id))
        })
        .filter(|entry| {
            matches!(
                entry.pointer("/info/role").and_then(Value::as_str),
                Some("user" | "assistant")
            ) && entry.pointer("/info/summary").and_then(Value::as_bool) != Some(true)
        })
        .find_map(|entry| {
            let message_id = entry.pointer("/info/id")?.as_str()?;
            let parts = entry.get("parts")?.as_array()?;
            let user = entry.pointer("/info/role").and_then(Value::as_str) == Some("user");
            parts
                .iter()
                .filter(|part| {
                    part.get("type").and_then(Value::as_str) == Some("text")
                        && part.get("synthetic").and_then(Value::as_bool) != Some(true)
                })
                .take(if user { 1 } else { usize::MAX })
                .filter(|part| part.get("ignored").and_then(Value::as_bool) != Some(true))
                .find_map(|part| {
                    let text = part.get("text")?.as_str()?;
                    let hit = matcher.find(text)?;
                    Some(SessionSearchMatch {
                        message_id: message_id.to_owned(),
                        block_id: part.get("id")?.as_str()?.to_owned(),
                        excerpt: make_excerpt(text, hit.start()),
                    })
                })
        })
}

fn make_excerpt(text: &str, match_start: usize) -> String {
    let start = text[..match_start]
        .char_indices()
        .rev()
        .nth(EXCERPT_CONTEXT.saturating_sub(1))
        .map_or(0, |(index, _)| index);
    let remaining = &text[start..];
    let end = remaining
        .char_indices()
        .nth(EXCERPT_LENGTH)
        .map_or(remaining.len(), |(index, _)| index);
    let preview = remaining[..end]
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        preview,
        if end < remaining.len() { "…" } else { "" }
    )
}

#[cfg(test)]
mod tests;
