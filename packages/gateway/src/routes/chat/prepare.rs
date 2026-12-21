use super::model_availability::{RefusalContext, RequestedModel};
use super::resolve_names::{
    DECLARATIVE_PLUGIN_NAMES, MCP_SERVER_NAMES, SKILL_NAMES, validated_resolve_names,
};
use super::turn_denial_audit::{TurnDenialAudit, evaluate_turn_policy_audited};
use super::*;

#[path = "prepare_mcp_access.rs"]
mod mcp_access;
use mcp_access::resolve_mcp_enforcement;
pub(crate) use mcp_access::{fetch_mcp_access_decision, narrow_mcp_enforcement};

pub(crate) struct PrepareChatInput {
    pub authed: AuthContext,
    pub db: Db,
    pub kek: Arc<RootKek>,
    pub admin: Arc<dyn AdminClient>,
    pub providers: Arc<ProviderRegistry>,
    pub rate_limiter: RateLimiter,
    pub scanner: Arc<dyn AttachmentScanner>,
    pub advisor: Arc<dyn AdvisorEvaluator>,
    pub title_model: Option<ModelInfo>,
    pub body: ChatCompletionBody,
    pub origin: super::turn_replay::TurnOrigin,
    pub request_id: Uuid,
    pub caller: CallerMeta,
    pub wire_mode: WireMode,
    pub stream_include_usage: bool,
    pub capability_surface: super::provider_capability::GatewayCapabilitySurface,
    pub request_log_surface: super::request_log::RequestLogSurface,
}

pub(crate) fn prepend_language_block(
    messages: &mut Vec<ChatMessage>,
    language_block: Option<&str>,
) {
    if let Some(block) = language_block.filter(|block| !block.is_empty()) {
        messages.insert(0, ChatMessage::text(MessageRole::System, block.to_string()));
    }
}

fn latest_user_attachments(messages: &[ChatMessage], current: usize) -> &[Attachment] {
    if current == 0 {
        return &[];
    }
    messages
        .iter()
        .rev()
        .find(|message| message.role == MessageRole::User)
        .map_or(&[], |message| message.attachments.as_slice())
}

fn evidence_file(attachment: &Attachment) -> crate::wiki_seam::EvidenceFileRef {
    crate::wiki_seam::EvidenceFileRef {
        name: Some(attachment.filename.clone()),
        file_type: Some(attachment.mime_type.clone()),
        source_ref: Some(format!("gateway:attachment:{}", attachment.filename)),
        classification: None,
        connector: Some("upload".to_string()),
        used_in_answer: None,
        citation: None,
    }
}

pub(crate) async fn prepare_start_stream_params(
    input: PrepareChatInput,
) -> Result<StartStreamParams> {
    let PrepareChatInput {
        authed,
        db,
        kek,
        admin,
        providers,
        rate_limiter,
        scanner,
        advisor,
        title_model,
        mut body,
        origin,
        request_id,
        caller,
        wire_mode,
        stream_include_usage,
        capability_surface,
        request_log_surface,
    } = input;
    let turn_parameters = super::turn_replay::StoredTurnParameters::from_body(&body);
    let started = Instant::now();
    crate::delegation_scope::refuse_turn_tools(
        authed.delegation(),
        &body.mcp_names,
        &body.declarative_plugin_names,
    )?;
    let skill_names = validated_resolve_names(&body.skill_names, SKILL_NAMES)?;
    let activated_mcp_names = validated_resolve_names(
        &mcp_allowlists::effective_mcp_server_names(
            &body.mcp_names,
            authed.integration_mcp_server_names(),
        ),
        MCP_SERVER_NAMES,
    )?;
    let declarative_plugin_names =
        validated_resolve_names(&body.declarative_plugin_names, DECLARATIVE_PLUGIN_NAMES)?;
    let client_tools_unavailable = super::pre_dispatch_gates::filter_integration_client_tools(
        &admin, &authed, request_id, &mut body,
    )
    .await?;

    let persona_selector = super::system_context::PersonaSelector {
        id: body.persona_id,
        name: body.persona_name.as_deref(),
        app: crate::admin::PersonaApp::for_caller(
            authed.client_type(),
            authed.delegation().is_some(),
        ),
    };
    let persona =
        super::system_context::resolve_persona(admin.as_ref(), authed.tenant(), persona_selector)
            .await;
    let persona_plan = super::persona_model::plan_for_turn(&authed, persona.as_ref().ok());
    let persona_permission = persona.as_ref().ok().map(|info| info.permission.clone());
    let wiki_participation = crate::wiki_seam::WikiParticipation::for_turn(
        crate::extensions::current()
            .wiki
            .map(|installed| installed.search_tool()),
        persona.as_ref().ok().map(|info| &info.permission),
        &body.tool_preferences,
    );
    let routing_text = if persona_plan.routes() {
        origin.routing_text(&db, &kek, &authed, &body).await?
    } else {
        String::new()
    };
    let selected = super::persona_model::entitled_turn_model(
        &RefusalContext {
            admin: &admin,
            authed: &authed,
            providers: providers.as_ref(),
            caller: &caller,
            request_id,
            session_id: Some(body.session_id),
            surface: request_log_surface,
            started,
            wire_user_hash: wire_user_hash(body.wire_user.as_deref()),
        },
        &RequestedModel {
            model: &body.model,
            provider_id: body.provider_id.as_deref(),
        },
        &persona_plan,
        &routing_text,
    )
    .await?;

    crate::policy_hold::begin_turn(&db, &authed, body.session_id).await?;
    let history_owner = ensure_session_provisioned(&db, &kek, &authed, body.session_id).await?;

    let context_policy = crate::context_policy::for_turn(
        crate::context_policy::shared(),
        admin.as_ref(),
        authed.tenant(),
    )
    .await;
    let client_owns_compaction = body.client_compaction;

    let loaded = origin
        .history(&db, &kek, &authed, history_owner, &body)
        .await?;
    let stored = super::turn_files::stored_files(&db, &authed, &loaded).await?;
    let turn_files = super::turn_files::split_files(&body, &loaded, origin.is_fresh(), stored);
    let image_parts = turn_files.current_count();
    let attachment_policy = if !turn_files.has_any() {
        AttachmentPolicy {
            enabled: true,
            max_file_bytes: MAX_FILE_BYTES as u64,
            max_total_bytes: MAX_TOTAL_BYTES as u64,
            max_file_count: MAX_FILE_COUNT as u32,
            allowed_mime_types: Vec::new(),
        }
    } else {
        admin.attachment_policy(authed.tenant()).await?
    };
    if wire_mode.error_family() == gateway_core::error_family::ErrorFamily::OpenAi {
        crate::openai_media::refuse_images_when_attachments_disabled(
            &attachment_policy,
            image_parts,
        )?;
    }
    let requires_vision = turn_files.has_current();

    let mut user_messages = loaded.messages;

    let (
        data_protection_entitled,
        secret_scanning_entitled,
        advisor_entitled,
        observability_entitled,
        chat_audit_enabled,
        wiki,
    ) = {
        let license = super::license_status_cached(&admin, &rate_limiter, authed.tenant()).await?;
        (
            crate::entitlement::token_grants_feature(
                license.entitlement_token.as_ref(),
                "dataProtection",
            ),
            crate::entitlement::token_grants_feature(
                license.entitlement_token.as_ref(),
                "basicSecretScanning",
            ),
            crate::entitlement::token_grants_feature(license.entitlement_token.as_ref(), "advisor"),
            super::observability_from_license(&license),
            license.chat_audit_licensed(),
            crate::routes::wiki::licensed_wiki(&license),
        )
    };
    let content_scanning_entitled = data_protection_entitled || secret_scanning_entitled;
    let placed = super::turn_files::place_turn_files(
        &super::turn_files::FileScope {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: admin.as_ref(),
            policy: &attachment_policy,
            scanner: &scanner,
            scanning_entitled: data_protection_entitled,
        },
        turn_files,
        &mut user_messages,
    )
    .await?;
    let mut user_messages = crate::wiki_seam::strip_enterprise_wiki_context_messages(user_messages);
    let attachment_count = u32::try_from(placed.count).unwrap_or(u32::MAX);
    let attachment_bytes = u64::try_from(placed.total_bytes).unwrap_or(u64::MAX);

    if placed.current_bytes > 0 {
        rate_limiter
            .check_bytes(
                authed.tenant(),
                authed.user(),
                u64::try_from(placed.current_bytes).unwrap_or(u64::MAX),
            )
            .await?;
    }

    let content_scanner = if content_scanning_entitled {
        crate::content_dlp::build_content_scanner(admin.clone())
    } else {
        None
    };
    let mut reply_masker: Option<Arc<dyn crate::content_dlp::ReplyMasker>> = None;
    let mut inbound_redactions = 0usize;
    if let Some(scanner) = content_scanner.as_ref() {
        let scan_ctx = gateway_core::content_dlp::DlpScanContext::surface(origin.prompt_surface())
            .with_request(request_id)
            .with_session(body.session_id);
        let outbound = crate::content_dlp::scan_outbound_history(
            scanner.as_ref(),
            &authed,
            &scan_ctx,
            &mut user_messages,
        )
        .await?;
        reply_masker = outbound.reply_masker;
        inbound_redactions += outbound.redactions;
    }
    crate::content_dlp::plant_canary(content_scanner.as_deref(), &authed, &mut user_messages)
        .await?;

    let last_user_content = user_messages
        .iter()
        .rev()
        .find(|m| m.role == MessageRole::User)
        .map(|m| m.content.clone());

    let turn_policy = evaluate_turn_policy_audited(
        TurnDenialAudit {
            admin: &admin,
            authed: &authed,
            session_id: Some(body.session_id),
            request_id,
            selected: &selected,
            caller: &caller,
            wire_user_hash: wire_user_hash(body.wire_user.as_deref()),
            surface: request_log_surface,
            started,
        },
        last_user_content.as_deref(),
    )
    .await?;

    let selected = turn_policy.selected;
    if user_messages
        .iter()
        .any(|message| message.reasoning.is_some())
        && !providers
            .get(&selected.provider_id)
            .is_some_and(|provider| provider.supports_reasoning_history())
    {
        return Err(GatewayError::BadRequest(
            crate::error::BadRequestInfo::with_param(
                "reasoning history is unsupported for this provider protocol",
                "messages.reasoning_content",
            ),
        ));
    }

    let capability_hints = super::provider_capability::RequestCapabilityHints {
        requires_tools: body
            .tools
            .as_ref()
            .map(|tools| !tools.is_empty())
            .unwrap_or(false)
            || body.tool_choice.is_some()
            || !body.mcp_names.is_empty()
            || !body.declarative_plugin_names.is_empty(),
        requires_json_schema: matches!(
            body.response_format,
            Some(gateway_core::request_options::ResponseFormat::JsonSchema { .. })
        ),
        requires_vision,
    };
    super::provider_capability::enforce_runtime_capability(
        admin.clone(),
        &authed,
        &providers,
        &selected,
        crate::routes::chat::provider_capability::CapabilityCheck {
            surface: capability_surface,
            hints: capability_hints,
            request_id,
            request_log_surface: Some(request_log_surface),
        },
    )?;
    let model_input_check = || super::model_inputs::ModelInputCheck {
        admin: &admin,
        authed: &authed,
        selected: &selected,
        request_id,
        surface: request_log_surface,
    };
    super::model_inputs::enforce_model_inputs(
        model_input_check(),
        latest_user_attachments(&user_messages, placed.current_binaries),
    )
    .await?;
    let attachments_omitted = placed.omitted.saturating_add(
        super::model_inputs::leave_out_unaccepted(model_input_check(), &mut user_messages).await,
    );
    let reasoning =
        super::model_reasoning::turn_reasoning(&admin, &authed, &selected, body.reasoning_effort)
            .await;
    let turn_options = crate::model_options::for_turn(
        crate::model_options::TurnScope {
            admin: &admin,
            authed: &authed,
            providers: &providers,
            selected: &selected,
            tuning: crate::extensions::current().model_options,
        },
        crate::model_options::Sampling::from_body(&body),
    )
    .await?;
    let providers = turn_options.providers;
    let sampling = turn_options.sampling;

    let reply_persona_name = persona
        .as_ref()
        .ok()
        .filter(|_| {
            wire_mode == WireMode::Native
                && history_owner == super::turn_history::HistoryOwner::Server
        })
        .map(|info| info.name.clone());
    let system_context = super::system_context::assemble_system_context_for(
        admin.as_ref(),
        authed.tenant(),
        persona_selector,
        persona,
    )
    .await?;
    system_context.prepend_to(&mut user_messages);
    let persona_label = system_context.persona_label;
    let language_policy = system_context.language_policy;
    let organisation_policy = system_context.organisation_policy;

    if !skill_names.is_empty() {
        let skills = admin.resolve_skills(authed.tenant(), &skill_names).await?;
        for skill in skills.into_iter().rev() {
            if skill.content.is_empty() {
                continue;
            }
            user_messages.insert(
                0,
                ChatMessage::text(
                    MessageRole::System,
                    format!("# Skill: {}\n\n{}", skill.name, skill.content),
                ),
            );
        }
    }

    let governance = mcp_allowlists::mcp_governance_mode_from_env(crate::clock::now())
        .unwrap_or(mcp_allowlists::McpGovernanceMode::Enforce);
    let mcp_listing_surface = match capability_surface {
        super::provider_capability::GatewayCapabilitySurface::ChatCompletionsNonstream => {
            mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM
        }
        super::provider_capability::GatewayCapabilitySurface::ChatCompletionsStream => {
            mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_STREAM
        }
        _ => mcp_allowlists::MCP_ALLOWLIST_SURFACE_RESPONSES,
    };

    let mut mcp_registry: Option<SharedMcpRegistry> = None;
    if !activated_mcp_names.is_empty() {
        let names: Vec<String> = activated_mcp_names.clone();
        tracing::debug!(servers = ?names, "mcp integrations requested for chat turn");
        match admin
            .resolve_mcp_servers(authed.tenant(), &activated_mcp_names)
            .await
        {
            Ok(resolved)
                if !crate::delegation_scope::shared_credentials_only(
                    authed.delegation(),
                    &resolved,
                ) =>
            {
                return Err(GatewayError::Forbidden(
                    crate::error::ForbiddenReason::BotScope,
                ));
            }
            Ok(resolved) if resolved.is_empty() => {
                warn!(servers = ?names, "mcp servers not found, continuing without tools");
            }
            Ok(resolved) => match McpRegistry::from_resolved(resolved).await {
                Ok(mut registry) => {
                    let enforcement = resolve_mcp_enforcement(
                        admin.as_ref(),
                        &authed,
                        &persona_label,
                        governance,
                        mcp_listing_surface,
                        &registry.offered_policy_names(),
                    )
                    .await?;
                    if !registry.servers_pending_user_authorisation().is_empty()
                        && governance.enforces()
                    {
                        debug!(
                            count = registry.servers_pending_user_authorisation().len(),
                            "mcp servers require per-principal authorisation"
                        );
                        return Err(GatewayError::McpAuthorizationRequired);
                    }
                    let report = registry.retain_allowed(enforcement);
                    tracing::debug!(
                        mode = governance.as_str(),
                        policy = mcp_allowlists::MCP_ALLOWLIST_POLICY_VERSION,
                        offered = report.offered,
                        retained = report.retained,
                        denied = report.denied,
                        drifted = report.drifted,
                        unmapped = report.unmapped,
                        "mcp listing narrowed to the resolved allow-set"
                    );
                    if report.drifted > 0 {
                        debug!(
                            code = mcp_allowlists::safe_deny_for_class(
                                mcp_allowlists::McpAllowlistDenyClass::DefinitionDrift,
                                None,
                            )
                            .safe_code,
                            count = report.drifted,
                            "mcp tools blocked pending drift review"
                        );
                    }
                    if report.unmapped > 0 {
                        debug!(
                            code = mcp_allowlists::safe_deny_for_class(
                                mcp_allowlists::McpAllowlistDenyClass::UnmappedServer,
                                None,
                            )
                            .safe_code,
                            count = report.unmapped,
                            "mcp tools dropped because their server is not governed"
                        );
                    }
                    if let Some(notice) = registry.unavailable_notice() {
                        user_messages.insert(0, ChatMessage::text(MessageRole::System, notice));
                    }
                    if registry.is_empty() {
                        warn!("mcp registry empty after governance, continuing without tools");
                    } else {
                        let active = registry.allowed_server_names();
                        user_messages.insert(
                            0,
                            ChatMessage::text(
                                MessageRole::System,
                                format!(
                                    "MCP integrations available for this turn: {}. \
                                     Prefer these tools over guessing data they can retrieve.",
                                    active.join(", ")
                                ),
                            ),
                        );
                        mcp_registry = Some(Arc::new(registry));
                    }
                }
                Err(e) => {
                    if let Some(typed) = crate::mcp::McpToolError::from_anyhow(&e)
                        && governance.enforces()
                        && let Some(transport) = typed.to_gateway_error()
                    {
                        return Err(transport);
                    }
                    warn!(
                        error = %e,
                        servers = ?names,
                        "mcp tools unavailable, continuing without tools"
                    );
                }
            },
            Err(e) => {
                warn!(
                    error = %e,
                    servers = ?names,
                    "mcp server resolution failed, continuing without tools"
                );
            }
        }
    }

    let mut declarative_registry: Option<Arc<crate::declarative::DeclarativeRegistry>> = None;
    if !declarative_plugin_names.is_empty() {
        tracing::debug!(plugins = ?declarative_plugin_names, "declarative plugins requested for chat turn");
        match admin
            .resolve_declarative_plugins(authed.tenant(), &declarative_plugin_names)
            .await
        {
            Ok(wires) => {
                let mut resolved = Vec::new();
                for wire in wires {
                    match crate::declarative::resolved_plugin(wire) {
                        Ok(plugin) => resolved.push(plugin),
                        Err(errors) => {
                            warn!(?errors, "skipping invalid declarative manifest");
                        }
                    }
                }
                let registry = crate::declarative::DeclarativeRegistry::from_resolved(resolved);
                if !registry.is_empty() {
                    declarative_registry = Some(Arc::new(registry));
                }
            }
            Err(e) => {
                warn!(error = %e, "declarative plugin resolution failed, continuing without tools");
            }
        }
    }

    let client_owns_tool_loop = body.tools.is_some() || authed.claims_engine_client();
    let mut agent_tool_registry: Option<SharedAgentToolRegistry> = None;
    let mut tools_unavailable = client_tools_unavailable;

    if !client_owns_tool_loop {
        let mut registry = AgentToolRegistry::build(
            admin.clone(),
            rate_limiter.clone(),
            authed.clone(),
            crate::agent_tools::AgentToolAttribution {
                persona_name: persona_label.clone(),
                provider_id: Some(selected.provider_id.clone()),
                model_id: Some(selected.model_id.clone()),
            },
            crate::agent_tools::AgentToolSources {
                mcp: mcp_registry.clone(),
                declarative: declarative_registry.clone(),
            },
        )
        .await;
        registry.enable_subagent_model(crate::subagent_model::SubagentModelScope {
            providers: providers.clone(),
            content_scanner: content_scanner.clone(),
            selected: selected.clone(),
            session_id: body.session_id,
            request_log_surface,
            caller: caller.clone(),
            max_tokens: sampling.max_tokens,
        });
        registry.apply_tool_preferences(&body.tool_preferences);
        if let Some(permission) = persona_permission.as_ref() {
            registry.apply_persona_permissions(permission);
        }
        let setup = super::tool_approvals::turn_approvals(super::tool_approvals::ApprovalSetup {
            admin: &admin,
            store: Arc::new(crate::tool_approval::store::RedisApprovalStore::new(
                rate_limiter.redis().clone(),
            )),
            authed: &authed,
            wire_mode,
            session_id: body.session_id,
            request_id,
            policy_fingerprint: registry.approval_fingerprint(),
        });
        registry.enable_approvals(setup.approvals, setup.audit);
        if !registry.is_empty()
            && let Some(allowance) = super::key_tool_allowlist::key_tool_allowance(
                super::key_tool_allowlist::KeyAllowanceScope {
                    admin: &admin,
                    authed: &authed,
                    governance,
                    selected: &selected,
                    request_id,
                    surface: request_log_surface,
                },
            )
            .await?
        {
            let narrowing = registry.restrict_to(allowance);
            tracing::debug!(
                offered = narrowing.offered,
                retained = narrowing.retained,
                "gateway tools narrowed to the integration key tool allowlist"
            );
        }
        if registry.has_managed_tools() {
            let managed_tool_names = registry.managed_tool_names();
            if !managed_tool_names.is_empty() {
                let tool_hint = format!(
                    "Enterprise agent tools active for this turn: {}. \
                     Use these tools to search documentation and the web \
                     before answering from memory.",
                    managed_tool_names.join(", ")
                );
                user_messages.insert(0, ChatMessage::text(MessageRole::System, tool_hint));
            }
        }
        tools_unavailable |= registry.tools_unavailable();
        if !registry.is_empty() {
            agent_tool_registry = Some(Arc::new(registry));
        }
    }

    let tools = if client_owns_tool_loop {
        body.tools.clone()
    } else {
        agent_tool_registry
            .as_ref()
            .map(|registry| registry.tool_definitions())
    };

    let advisor = super::mcp_tool_risk::reviewing_destructive_mcp(
        advisor,
        advisor_entitled,
        super::mcp_tool_risk::destructive_mcp_source(
            &admin,
            &persona_label,
            mcp_registry.as_deref(),
            client_owns_tool_loop.then_some(tools.as_deref()).flatten(),
        ),
    );

    let tool_choice = if !client_owns_tool_loop && agent_tool_registry.is_some() {
        Some(gateway_core::request_options::ToolChoice::Mode(
            gateway_core::request_options::ToolChoiceMode::Auto,
        ))
    } else {
        body.tool_choice.clone()
    };

    if let Some(override_prompt) = body
        .system_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let scanned = if let Some(scanner) = content_scanner.as_ref() {
            let outcome = scanner
                .process(
                    &authed,
                    &gateway_core::content_dlp::DlpScanContext::surface(
                        gateway_core::content_dlp::DLP_SURFACE_SYSTEM_OVERRIDE,
                    ),
                    override_prompt,
                )
                .await?;
            inbound_redactions += outcome.redactions;
            outcome.text
        } else {
            override_prompt.to_string()
        };
        user_messages.insert(0, ChatMessage::text(MessageRole::System, scanned));
    }

    let is_first_user_turn = origin.is_fresh()
        && session_title::count_user_messages(&db, &authed, body.session_id).await? == 0;

    let user_message_id = match (origin.replayed_user_message(), last_user_content.as_deref()) {
        (Some(replayed), _) => Some(replayed),
        (None, Some(content)) => {
            let parent = origin
                .new_message_parent(&db, &authed, body.session_id)
                .await?;
            Some(
                persist_message(
                    &db,
                    &authed,
                    &kek,
                    crate::routes::chat::NewMessage {
                        session_id: body.session_id,
                        role: MessageRole::User,
                        content,
                        model: &selected,
                        parent_id: parent,
                        tokens_prompt: 0,
                        tokens_completion: 0,
                        turn_parameters: Some(super::turn_replay::MessageTurnMetadata::Replay(
                            &turn_parameters,
                        )),
                    },
                )
                .await?,
            )
        }
        (None, None) => None,
    };

    let current_binaries = latest_user_attachments(&user_messages, placed.current_binaries);
    if let Some(mid) = user_message_id
        && origin.replayed_user_message().is_none()
        && !current_binaries.is_empty()
        && let Err(e) = persist_attachments(&db, &authed, &kek, mid, current_binaries).await
    {
        warn!(error = %e, count = current_binaries.len(), "persist attachments failed");
    }
    let evidence_files: Vec<crate::wiki_seam::EvidenceFileRef> =
        current_binaries.iter().map(evidence_file).collect();

    crate::session_retention::spawn_sweep(
        db.clone(),
        admin.clone(),
        authed.tenant(),
        Some(body.session_id),
    );

    let (user_messages, compacted) = crate::session_compaction::compact_for_turn(
        crate::session_compaction::AutoCompactInput {
            db: &db,
            kek: &kek,
            authed: &authed,
            admin: admin.as_ref(),
            providers: &providers,
            session_id: body.session_id,
            model: &selected,
            policy: &context_policy,
            content_scanner: content_scanner.as_deref(),
            request_log_surface,
        },
        client_owns_compaction,
        user_messages,
    )
    .await;
    let mut user_messages = user_messages;

    let mut wiki_injected: Vec<crate::wiki_seam::WikiInjectMeta> = Vec::new();
    let mut wiki_retrieval_query: Option<String> = None;
    let mut wiki_retrieval_audit_id: Option<String> = None;
    let wiki_fetched = match wiki {
        Some(wiki) => {
            wiki.fetch_context(crate::wiki_seam::WikiContextQuery {
                participation: wiki_participation,
                authed: &authed,
                admin: admin.as_ref(),
                session_id: body.session_id,
                request_id,
                query: last_user_content.as_deref().unwrap_or_default(),
                model_id: Some(selected.model_id.as_str()),
            })
            .await
        }
        None => None,
    };
    if let Some(fetched) = wiki_fetched {
        wiki_injected = fetched.sections;
        wiki_retrieval_query = Some(fetched.query);
        wiki_retrieval_audit_id = fetched.audit_id;
        user_messages.insert(0, ChatMessage::text(MessageRole::System, fetched.block));
    }

    super::turn_files::note_omitted(&mut user_messages, attachments_omitted);

    Ok(StartStreamParams {
        reply_persona_name,
        authed,
        db,
        kek,
        admin,
        providers,
        advisor,
        advisor_entitled,
        observability_entitled,
        chat_audit_enabled,
        reply_masker,
        inbound_redactions,
        content_scanner: content_scanner.clone(),
        session_id: body.session_id,
        selected,
        history: user_messages,
        temperature: sampling.temperature,
        max_tokens: sampling.max_tokens,
        user_message_id,
        request_id,
        caller,
        usage_persona: crate::usage_persona::reportable_persona_name(body.persona_name.as_deref())
            .map(str::to_string),
        attachment_count,
        attachment_bytes,
        attachments_omitted,
        tools_unavailable,
        tools,
        tool_choice,
        top_p: sampling.top_p,
        store: body.store,
        reasoning_effort: reasoning.effort,
        reasoning_model: reasoning.model,
        thinking_budget: body.thinking_budget,
        user_content: last_user_content,
        is_first_user_turn,
        title_model,
        wire_mode,
        stream_include_usage,
        responses_echo: Default::default(),
        request_log_surface,
        response_format: sampling.response_format,
        stop: sampling.stop,
        presence_penalty: sampling.presence_penalty,
        frequency_penalty: sampling.frequency_penalty,
        seed: sampling.seed,
        wire_user_hash: wire_user_hash(body.wire_user.as_deref()),
        agent_tool_registry,
        wiki,
        wiki_participation,
        wiki_injected,
        wiki_retrieval_query,
        wiki_retrieval_audit_id,
        evidence_files,
        prose_cleanup: language_policy.cleanup,
        organisation_policy,
        lifecycle: crate::lifecycle::global().clone(),
        compacted,
    })
}
