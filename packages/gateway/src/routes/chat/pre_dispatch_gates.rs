use super::*;

pub(crate) async fn enforce_mcp_tool_allowlist(
    params: &StartStreamParams,
    surface: &'static str,
) -> Result<()> {
    let governance = mcp_allowlists::mcp_governance_mode_from_env(crate::clock::now())
        .unwrap_or(mcp_allowlists::McpGovernanceMode::Enforce);

    let integration_key_id = params.authed.integration_key_id();
    if integration_key_id.is_none() {
        return Ok(());
    }

    let requested = mcp_allowlists::extract_tool_capability_names(params.tools.as_deref());
    if requested.is_empty() {
        return Ok(());
    }

    if mcp_allowlists::client_declared_tools_are_exempt(
        params.agent_tool_registry.is_some(),
        params.authed.integration_allows_client_declared_tools(),
    ) {
        return Ok(());
    }

    let tenant_id = params.authed.tenant().to_string();
    let integration_key_id_str = integration_key_id.map(|id| id.to_string());

    let allowlist_owned = match integration_key_id {
        Some(key_id) => match params
            .admin
            .fetch_mcp_tool_allowlist(&params.authed, key_id)
            .await
        {
            Ok(entries) => entries,
            Err(_) => {
                return deny_mcp_allowlist_decision(
                    params,
                    mcp_allowlists::deny_store_unavailable(),
                    governance,
                );
            }
        },
        None => Vec::new(),
    };

    let allowlist_refs: Vec<&str> = allowlist_owned.iter().map(String::as_str).collect();
    let requested_refs: Vec<&str> = requested.iter().map(String::as_str).collect();
    let decision = mcp_allowlists::decide_mcp_allowlist(&mcp_allowlists::McpAllowlistInput {
        surface,
        trusted_tenant_id: Some(tenant_id.as_str()),
        trusted_integration_key_id: integration_key_id_str.as_deref(),
        trusted_user_id: None,
        client_supplied_tenant_id: None,
        client_supplied_user_id: None,
        client_supplied_allowlist_authority: None,
        allowlist_entries: &allowlist_refs,
        requested_capabilities: &requested_refs,
    });

    deny_mcp_allowlist_decision(params, decision, governance)
}

pub(super) fn enqueue_pre_dispatch_deny_request_log(
    params: &StartStreamParams,
    outcome: &str,
    error_class: &str,
    safe_code: &str,
) {
    request_log::enqueue_pre_dispatch_deny_request_log(
        params.admin.clone(),
        &params.authed,
        &request_log::PreDispatchDenial {
            selected: &params.selected,
            request_id: params.request_id,
            surface: params.request_log_surface,
            outcome,
            error_class,
            safe_code,
            latency_ms: None,
        },
    );
}

pub(super) fn deny_mcp_allowlist_decision(
    params: &StartStreamParams,
    decision: mcp_allowlists::McpAllowlistDecision,
    governance: mcp_allowlists::McpGovernanceMode,
) -> Result<()> {
    match decision {
        mcp_allowlists::McpAllowlistDecision::Allow { .. } => Ok(()),
        mcp_allowlists::McpAllowlistDecision::Deny(deny) if !governance.enforces() => {
            debug!(
                summary = %mcp_allowlists::decision_loggable_summary(
                    &mcp_allowlists::McpAllowlistDecision::Deny(deny)
                ),
                mode = governance.as_str(),
                "mcp allowlist would have denied this request"
            );
            Ok(())
        }
        mcp_allowlists::McpAllowlistDecision::Deny(deny) => {
            debug!(
                summary = %mcp_allowlists::decision_loggable_summary(
                    &mcp_allowlists::McpAllowlistDecision::Deny(deny.clone())
                ),
                "mcp allowlist denied before provider dispatch"
            );
            enqueue_pre_dispatch_deny_request_log(
                params,
                deny.request_log_outcome,
                deny.request_log_error_class,
                deny.safe_code,
            );
            Err(mcp_allowlists::tool_allowlist_refusal(&deny))
        }
    }
}

pub(super) fn enforce_ce_guardrail_chat_nonstream(params: &StartStreamParams) -> Result<()> {
    let enabled = ce_guardrails::ce_guardrail_runtime_enabled_from(
        std::env::var(ce_guardrails::CE_GUARDRAIL_FEATURE_FLAG_ENV)
            .ok()
            .as_deref(),
    );
    if !enabled {
        return Ok(());
    }

    let has_tools = params
        .tools
        .as_ref()
        .map(|tools| !tools.is_empty())
        .unwrap_or(false);
    let has_tool_choice = params.tool_choice.is_some();
    let has_tool_message = params.history.iter().any(|message| {
        matches!(message.role, crate::providers::MessageRole::Tool)
            || message.tool_call_id.is_some()
            || message
                .tool_calls
                .as_ref()
                .is_some_and(|calls| !calls.is_empty())
    });
    let has_attachments = params
        .history
        .iter()
        .any(|message| !message.attachments.is_empty())
        || params.attachment_count > 0;
    let has_agent_tools = params.agent_tool_registry.is_some();
    let high_risk = ce_guardrails::unsupported_high_risk_request_shape(
        has_tools,
        has_tool_choice,
        has_tool_message,
        has_attachments,
        has_agent_tools,
    );

    let haystack_owned: Vec<String> = params
        .history
        .iter()
        .map(|message| message.content.clone())
        .filter(|content| !content.trim().is_empty())
        .collect();
    let haystack_refs: Vec<&str> = haystack_owned.iter().map(String::as_str).collect();
    let tenant = params.authed.tenant().to_string();

    let decision = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
        enabled: true,
        surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
        stream: false,
        trusted_tenant_id: Some(tenant.as_str()),
        client_supplied_tenant_id: None,
        client_supplied_user_id: None,
        client_supplied_model_authority: None,
        has_unsupported_high_risk_feature: high_risk,
        haystack_fragments: &haystack_refs,
    });

    deny_ce_guardrail_decision(params, decision)
}

pub(super) fn deny_ce_guardrail_decision(
    params: &StartStreamParams,
    decision: ce_guardrails::CeGuardrailDecision,
) -> Result<()> {
    match decision {
        ce_guardrails::CeGuardrailDecision::Disabled
        | ce_guardrails::CeGuardrailDecision::Allow => Ok(()),
        ce_guardrails::CeGuardrailDecision::Deny(deny) => {
            debug!(
                summary = %ce_guardrails::decision_loggable_summary(
                    &ce_guardrails::CeGuardrailDecision::Deny(deny.clone())
                ),
                "ce guardrail denied before provider dispatch"
            );
            enqueue_pre_dispatch_deny_request_log(
                params,
                deny.request_log_outcome,
                deny.request_log_error_class,
                deny.safe_code,
            );
            Err(GatewayError::BadRequest(deny.safe_message.into()))
        }
    }
}
