use super::*;

fn outcome_label(outcome: AuditOutcome) -> &'static str {
    match outcome {
        AuditOutcome::Success => "success",
        AuditOutcome::Cancelled => "cancelled",
        AuditOutcome::Error => "error",
        AuditOutcome::PolicyDenied => "policy_denied",
        AuditOutcome::QuotaExceeded => "quota_exceeded",
    }
}

pub(crate) type SpanWindow = (chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>);

pub(crate) struct ChatTraceSpans<'a> {
    pub(crate) request_id: Uuid,
    pub(crate) session_id: Uuid,
    pub(crate) selected: &'a ModelInfo,
    pub(crate) attachment_count: u32,
    pub(crate) outcome: AuditOutcome,
    pub(crate) prompt_tokens: u32,
    pub(crate) completion_tokens: u32,
    pub(crate) duration_ms: u64,
    pub(crate) assistant_persist_span: Option<SpanWindow>,
    pub(crate) title_generate_span: Option<SpanWindow>,
    pub(crate) provider_span: SpanWindow,
    pub(crate) usage_reported: bool,
    pub(crate) incoming_trace: Option<&'a crate::trace_context::TraceParent>,
}

pub(crate) async fn emit_chat_trace_spans(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthedUser,
    spans_in: ChatTraceSpans<'_>,
) {
    let ChatTraceSpans {
        request_id,
        session_id,
        selected,
        attachment_count,
        outcome,
        prompt_tokens,
        completion_tokens,
        duration_ms,
        assistant_persist_span,
        title_generate_span,
        provider_span,
        usage_reported,
        incoming_trace,
    } = spans_in;
    let end = chrono::Utc::now();
    let start = end - chrono::Duration::milliseconds(duration_ms as i64);
    let ids = crate::trace_context::ChatTraceIds::for_request(request_id, incoming_trace);
    let trace_id = ids.trace_id.clone();
    let root_span_id = ids.root_span_id.clone();
    let provider_span_id = ids.provider_span_id.clone();
    let status = TraceSpanStatus::from(outcome);
    let internal_attributes = TraceSpanAttributes {
        request_id,
        outcome,
        model: None,
    };
    let attributes = TraceSpanAttributes {
        model: Some(TraceSpanModelAttributes {
            model_id: selected.model_id.clone(),
            provider_id: selected.provider_id.clone(),
            prompt_tokens,
            completion_tokens,
            measurement_source: if usage_reported {
                MeasurementSource::Reported
            } else {
                MeasurementSource::Estimated
            },
            attachment_count,
        }),
        ..internal_attributes.clone()
    };

    let mut spans = Vec::with_capacity(4);

    spans.push(TraceSpanRecord {
        trace_id: trace_id.clone(),
        span_id: root_span_id.clone(),
        parent_span_id: ids.root_parent_span_id.clone(),
        name: "chat.request".into(),
        kind: Some("server".into()),
        service_name: Some("gateway".into()),
        session_id: Some(session_id.to_string()),
        user_id: Some(authed.user().as_uuid()),
        started_at: start,
        ended_at: Some(end),
        duration_ms: Some(duration_ms),
        status,
        attributes: attributes.clone(),
    });

    spans.push(TraceSpanRecord {
        trace_id: trace_id.clone(),
        span_id: provider_span_id,
        parent_span_id: Some(root_span_id.clone()),
        name: "provider.stream".into(),
        kind: Some("client".into()),
        service_name: Some("gateway".into()),
        session_id: Some(session_id.to_string()),
        user_id: Some(authed.user().as_uuid()),
        started_at: provider_span.0,
        ended_at: Some(provider_span.1),
        duration_ms: Some(
            (provider_span.1 - provider_span.0)
                .num_milliseconds()
                .max(0) as u64,
        ),
        status,
        attributes: attributes.clone(),
    });

    if let Some((s, e)) = assistant_persist_span {
        spans.push(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: crate::trace_context::derived_span_id(Uuid::new_v4(), "message.persist"),
            parent_span_id: Some(root_span_id.clone()),
            name: "message.persist".into(),
            kind: Some("internal".into()),
            service_name: Some("gateway".into()),
            session_id: Some(session_id.to_string()),
            user_id: Some(authed.user().as_uuid()),
            started_at: s,
            ended_at: Some(e),
            duration_ms: Some((e - s).num_milliseconds().max(0) as u64),
            status,
            attributes: internal_attributes.clone(),
        });
    }

    if let Some((s, e)) = title_generate_span {
        spans.push(TraceSpanRecord {
            trace_id: trace_id.clone(),
            span_id: crate::trace_context::derived_span_id(Uuid::new_v4(), "title.generate"),
            parent_span_id: Some(root_span_id),
            name: "title.generate".into(),
            kind: Some("internal".into()),
            service_name: Some("gateway".into()),
            session_id: Some(session_id.to_string()),
            user_id: Some(authed.user().as_uuid()),
            started_at: s,
            ended_at: Some(e),
            duration_ms: Some((e - s).num_milliseconds().max(0) as u64),
            status,
            attributes: internal_attributes,
        });
    }

    let batch = TraceSpanBatch { spans };

    tracing::debug!(
        trace_id = %trace_id,
        request_id = %request_id,
        session_id = %session_id,
        outcome = %outcome_label(outcome),
        "gateway chat trace spans emitted"
    );

    if let Err(e) = admin.post_trace_spans(batch).await {
        warn!(error = %e, "trace span post failed");
    }
}

pub(crate) async fn persist_attachments(
    db: &Db,
    authed: &AuthedUser,
    kek: &Arc<RootKek>,
    message_id: Uuid,
    attachments: &[Attachment],
) -> Result<()> {
    let mut scoped = db.scope(authed).await?;
    for att in attachments {
        let data_sealed = crypto::seal(
            kek,
            authed.tenant(),
            authed.user(),
            crypto::aad::ATTACHMENT,
            &att.data,
        )
        .map_err(GatewayError::Internal)?;
        let name_sealed = crypto::seal(
            kek,
            authed.tenant(),
            authed.user(),
            crypto::aad::ATTACHMENT,
            att.filename.as_bytes(),
        )
        .map_err(GatewayError::Internal)?;
        sqlx::query(
            "INSERT INTO chat_message_attachments (
                 message_id, tenant_id, user_id, filename_ct, filename_nonce,
                 mime, size_bytes, data_ct, data_nonce
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(message_id)
        .bind(authed.tenant().as_uuid())
        .bind(authed.user().as_uuid())
        .bind(&name_sealed.ciphertext)
        .bind(name_sealed.nonce.to_vec())
        .bind(&att.mime_type)
        .bind(att.data.len() as i64)
        .bind(&data_sealed.ciphertext)
        .bind(data_sealed.nonce.to_vec())
        .execute(scoped.tx().as_mut())
        .await?;
    }
    scoped.commit().await?;
    Ok(())
}

pub(crate) struct NewMessage<'a> {
    pub(crate) session_id: Uuid,
    pub(crate) role: MessageRole,
    pub(crate) content: &'a str,
    pub(crate) model: &'a ModelInfo,
    pub(crate) parent_id: Option<Uuid>,
    pub(crate) tokens_prompt: i32,
    pub(crate) tokens_completion: i32,
    pub(crate) turn_parameters: Option<&'a super::turn_replay::StoredTurnParameters>,
}

pub(crate) async fn persist_message(
    db: &Db,
    authed: &AuthedUser,
    kek: &Arc<RootKek>,
    message: NewMessage<'_>,
) -> Result<Uuid> {
    let NewMessage {
        session_id,
        role,
        content,
        model,
        parent_id,
        tokens_prompt,
        tokens_completion,
        turn_parameters,
    } = message;
    let sealed_parameters = turn_parameters
        .map(|parameters| parameters.seal(kek, authed))
        .transpose()?;
    let sealed = crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::MESSAGE_CONTENT,
        content.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let mut scoped = db.scope(authed).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (
             session_id, tenant_id, user_id, role, parent_id,
             content_ct, content_nonce, model_id, provider_id,
             tokens_prompt, tokens_completion,
             turn_parameters_ct, turn_parameters_nonce
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id",
    )
    .bind(session_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(role.as_str())
    .bind(parent_id)
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(&model.model_id)
    .bind(&model.provider_id)
    .bind(tokens_prompt)
    .bind(tokens_completion)
    .bind(
        sealed_parameters
            .as_ref()
            .map(|sealed| sealed.ciphertext.clone()),
    )
    .bind(
        sealed_parameters
            .as_ref()
            .map(|sealed| sealed.nonce.to_vec()),
    )
    .fetch_one(scoped.tx().as_mut())
    .await?;

    sqlx::query("UPDATE chat_sessions SET updated_at = now(), active_leaf_id = $2 WHERE id = $1")
        .bind(session_id)
        .bind(id)
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;
    Ok(id)
}

pub(crate) fn bot_origin(authed: &AuthedUser) -> Option<Uuid> {
    authed
        .delegation()
        .map(|delegation| delegation.bot_host_id())
}

pub(crate) async fn ensure_session_provisioned(
    db: &Db,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<super::turn_history::HistoryOwner> {
    let sealed = crypto::seal(
        kek,
        authed.tenant(),
        authed.user(),
        crypto::aad::SESSION_TITLE,
        b"New chat",
    )
    .map_err(GatewayError::Internal)?;

    let mut scoped = db.scope(authed).await?;
    sqlx::query(
        "INSERT INTO chat_sessions (id, tenant_id, user_id, title_ct, title_nonce, bot_host_id, history_owner)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(session_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(bot_origin(authed))
    .bind(super::turn_history::HistoryOwner::Client.as_str())
    .execute(scoped.tx().as_mut())
    .await?;

    let owner: Option<String> =
        sqlx::query_scalar("SELECT history_owner FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    scoped.commit().await?;

    match owner {
        Some(owner) => super::turn_history::HistoryOwner::from_column(&owner),
        None => Err(GatewayError::NotFound),
    }
}

pub(crate) async fn current_active_leaf(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<Option<Uuid>> {
    let mut scoped = db.scope(authed).await?;
    let row: Option<(Option<Uuid>,)> =
        sqlx::query_as("SELECT active_leaf_id FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    scoped.commit().await?;
    Ok(row.and_then(|(leaf,)| leaf))
}

pub(crate) struct StoredPath {
    pub(crate) ids: Vec<Uuid>,
    pub(crate) messages: Vec<ChatMessage>,
}

pub(crate) async fn load_active_path_with_ids(
    scoped: &mut crate::db::ScopedDb<'_>,
    kek: &Arc<RootKek>,
    authed: &AuthedUser,
    leaf_id: Uuid,
) -> Result<StoredPath> {
    let rows: Vec<HistoryRow> = sqlx::query_as(
        "WITH RECURSIVE path AS (
             SELECT id, parent_id, role, content_ct, content_nonce, 0 AS up
             FROM chat_messages WHERE id = $1
             UNION ALL
             SELECT m.id, m.parent_id, m.role, m.content_ct, m.content_nonce, p.up + 1
             FROM chat_messages m
             JOIN path p ON m.id = p.parent_id
         )
         SELECT id, role, content_ct, content_nonce FROM path ORDER BY up DESC",
    )
    .bind(leaf_id)
    .fetch_all(scoped.tx().as_mut())
    .await?;
    Ok(StoredPath {
        ids: rows.iter().map(HistoryRow::id).collect(),
        messages: decrypt_history(kek, authed, &rows)?,
    })
}
