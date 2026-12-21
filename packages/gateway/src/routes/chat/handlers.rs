use super::turn_replay::{TurnOrigin, load_turn_parameters};
use super::*;
use ellmgate_gateway_api::turn::{EditTurnRequest, RetryTurnRequest};

struct ReplayTurn {
    body: ChatCompletionBody,
    origin: TurnOrigin,
    request_id: Uuid,
    caller: CallerMeta,
    surface: request_log::RequestLogSurface,
}

async fn admit_turn(
    deps: &crate::state::TurnDeps,
    authed: &AuthContext,
) -> Result<tokio::sync::OwnedSemaphorePermit> {
    let permit = deps
        .stream_limit
        .0
        .clone()
        .try_acquire_owned()
        .map_err(|_| GatewayError::ServiceUnavailable)?;
    deps.rate_limiter
        .check_chat(authed.tenant(), authed.user())
        .await?;
    enforce_active(&deps.admin, authed).await?;
    enforce_license(&deps.admin, authed).await?;
    Ok(permit)
}

async fn target_message(
    scoped: &mut crate::db::ScopedDb<'_>,
    session_id: Uuid,
    message_id: Uuid,
) -> Result<Option<TargetRow>> {
    Ok(sqlx::query_as(
        "SELECT role, parent_id
         FROM chat_messages
         WHERE id = $1 AND session_id = $2",
    )
    .bind(message_id)
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?)
}

async fn replay_turn(
    authed: AuthContext,
    deps: crate::state::TurnDeps,
    turn: ReplayTurn,
    permit: tokio::sync::OwnedSemaphorePermit,
) -> Result<axum::response::Response> {
    let crate::state::TurnDeps {
        db,
        kek,
        admin,
        providers,
        rate_limiter,
        scanner,
        advisor,
        title_model,
        ..
    } = deps;
    let mut stream_params = prepare_start_stream_params(PrepareChatInput {
        authed,
        db,
        kek,
        admin,
        providers,
        rate_limiter,
        scanner,
        advisor,
        title_model,
        body: turn.body,
        origin: turn.origin,
        request_id: turn.request_id,
        caller: turn.caller,
        wire_mode: WireMode::Native,
        stream_include_usage: false,
        capability_surface: provider_capability::GatewayCapabilitySurface::ChatCompletionsStream,
        request_log_surface: turn.surface,
    })
    .await?;
    enforce_mcp_tool_allowlist(
        &mut stream_params,
        mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_STREAM,
    )
    .await?;
    let attachments_omitted = stream_params.attachments_omitted;
    let tools_unavailable = stream_params.tools_unavailable;
    let response = if stream_params.agent_tool_registry.is_some() {
        run_agentic_response(stream_params, WireMode::Native, true, false, Some(permit)).await?
    } else {
        start_stream(stream_params, Some(permit))
            .await?
            .into_response()
    };
    Ok(super::turn_files::with_tools_notice(
        super::with_attachment_notice(response, attachments_omitted),
        tools_unavailable,
    ))
}

pub(crate) async fn post_retry(
    authed: AuthContext,
    State(deps): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path((session_id, message_id)): Path<(Uuid, Uuid)>,
    body: Option<Json<RetryTurnRequest>>,
) -> Result<axum::response::Response> {
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &deps.trusted_proxies);
    let model_override = body
        .and_then(|Json(b)| b.model)
        .filter(|s| !s.trim().is_empty());
    let permit = admit_turn(&deps, &authed).await?;

    let mut scoped = deps.db.scope(&authed).await?;
    let owns_session: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    if owns_session.is_none() {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    }
    let Some(target) = target_message(&mut scoped, session_id, message_id).await? else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };
    if target.role != "assistant" {
        scoped.rollback().await?;
        return Err(GatewayError::BadRequest(
            "only assistant messages can be retried".into(),
        ));
    }
    let Some(user_message_id) = target.parent_id else {
        scoped.rollback().await?;
        return Err(GatewayError::BadRequest(
            "retry target has no parent turn".into(),
        ));
    };
    let parameters = load_turn_parameters(&mut scoped, &deps.kek, &authed, user_message_id).await?;
    scoped.commit().await?;

    replay_turn(
        authed,
        deps,
        ReplayTurn {
            body: parameters.replay_body(session_id, model_override),
            origin: TurnOrigin::Retry { user_message_id },
            request_id,
            caller,
            surface: request_log::RequestLogSurface::NativeRetry,
        },
        permit,
    )
    .await
}

pub(crate) async fn post_edit(
    authed: AuthContext,
    State(deps): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path((session_id, message_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<EditTurnRequest>,
) -> Result<axum::response::Response> {
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &deps.trusted_proxies);
    let content = body.content.trim().to_string();
    if content.is_empty() {
        return Err(GatewayError::BadRequest(
            "edited message must not be empty".into(),
        ));
    }
    if content.chars().count() > MAX_EDIT_CHARS {
        return Err(GatewayError::BadRequest("edited message too long".into()));
    }
    let model_override = body.model.filter(|s| !s.trim().is_empty());
    let permit = admit_turn(&deps, &authed).await?;

    let mut scoped = deps.db.scope(&authed).await?;
    let owns_session: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    if owns_session.is_none() {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    }
    let Some(target) = target_message(&mut scoped, session_id, message_id).await? else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };
    if target.role != "user" {
        scoped.rollback().await?;
        return Err(GatewayError::BadRequest(
            "only user messages can be edited".into(),
        ));
    }
    let parameters = load_turn_parameters(&mut scoped, &deps.kek, &authed, message_id).await?;
    scoped.commit().await?;

    replay_turn(
        authed,
        deps,
        ReplayTurn {
            body: parameters.replay_body(session_id, model_override),
            origin: TurnOrigin::Edit {
                parent_id: target.parent_id,
                content,
            },
            request_id,
            caller,
            surface: request_log::RequestLogSurface::NativeEdit,
        },
        permit,
    )
    .await
}

pub(crate) fn decrypt_history(
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    rows: &[HistoryRow],
) -> Result<Vec<ChatMessage>> {
    let mut history: Vec<ChatMessage> = Vec::with_capacity(rows.len());
    for row in rows {
        let content = crate::sealed_read::open_message_content(
            kek,
            authed.tenant(),
            authed.user(),
            row.id,
            row.content_ct.clone(),
            &row.content_nonce,
        );
        if !content.available {
            return Err(GatewayError::BadRequest(BadRequestInfo::new(
                "session content unavailable",
            )));
        }
        history.push(ChatMessage::text(
            parse_role(&row.role)
                .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored role corrupted")))?,
            content.text,
        ));
    }
    Ok(history)
}

const MAX_EDIT_CHARS: usize = 100_000;

#[derive(sqlx::FromRow)]
struct TargetRow {
    role: String,
    parent_id: Option<Uuid>,
}
