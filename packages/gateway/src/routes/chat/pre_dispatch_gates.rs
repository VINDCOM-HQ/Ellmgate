use super::*;

static CLIENT_TOOL_CATALOG_REPORTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(32);

pub(crate) async fn enforce_mcp_tool_allowlist(
    params: &mut StartStreamParams,
    surface: &'static str,
) -> Result<()> {
    let governance = mcp_allowlists::mcp_governance_mode_from_env(crate::clock::now())
        .unwrap_or(mcp_allowlists::McpGovernanceMode::Enforce);

    let integration_key_id = params.authed.integration_key_id();
    if integration_key_id.is_none() {
        return Ok(());
    }

    if params.agent_tool_registry.is_none() {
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

fn client_function_name(tool: &ToolDefinition) -> Option<&str> {
    let name = tool.function.name.as_str();
    (tool.r#type == "function"
        && !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')))
    .then_some(name)
}

fn observed_client_tools(tools: &[ToolDefinition]) -> Vec<String> {
    let mut names = std::collections::BTreeSet::new();
    for tool in tools {
        if let Some(name) = client_function_name(tool) {
            names.insert(name.to_owned());
        }
        if names.len() == 64 {
            break;
        }
    }
    names.into_iter().collect()
}

fn required_client_tool_unavailable(
    tools: &[ToolDefinition],
    choice: Option<&gateway_core::request_options::ToolChoice>,
) -> bool {
    use gateway_core::request_options::{ToolChoice, ToolChoiceMode};
    match choice {
        Some(ToolChoice::Mode(ToolChoiceMode::Required)) => tools.is_empty(),
        Some(ToolChoice::Function(named)) => !tools
            .iter()
            .any(|tool| client_function_name(tool) == Some(named.function.name.as_str())),
        _ => false,
    }
}

fn apply_client_tool_blocklist(
    tools: &mut Vec<ToolDefinition>,
    choice: &mut Option<gateway_core::request_options::ToolChoice>,
    blocked: &[String],
    enabled: bool,
) -> bool {
    let original_count = tools.len();
    let mut seen = std::collections::HashSet::new();
    tools.retain(|tool| {
        enabled
            && client_function_name(tool).is_some_and(|name| {
                !blocked.iter().any(|entry| entry == name) && seen.insert(name.to_owned())
            })
    });
    if tools.is_empty() && !required_client_tool_unavailable(tools, choice.as_ref()) {
        *choice = None;
    }
    original_count != tools.len()
}

pub(super) async fn filter_integration_client_tools(
    admin: &Arc<dyn AdminClient>,
    auth: &AuthContext,
    request_id: uuid::Uuid,
    body: &mut ChatCompletionBody,
) -> Result<bool> {
    let Some(key_id) = auth.integration_key_id() else {
        return Ok(false);
    };
    let Some(tools) = body.tools.as_mut().filter(|items| !items.is_empty()) else {
        if required_client_tool_unavailable(&[], body.tool_choice.as_ref()) {
            record_client_tool_policy_denial(admin, auth, request_id, body.session_id).await?;
            return Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed));
        }
        return Ok(body.tool_choice.take().is_some());
    };

    let lifecycle = crate::lifecycle::global();
    let names = observed_client_tools(tools);
    if !names.is_empty()
        && let Ok(permit) = CLIENT_TOOL_CATALOG_REPORTS.try_acquire()
    {
        let admin = Arc::clone(admin);
        let authed = auth.clone();
        lifecycle.spawn(async move {
            let _permit = permit;
            if admin
                .report_integration_client_tools(&authed, key_id, &names)
                .await
                .is_err()
            {
                debug!(%request_id, "integration client tool catalog update unavailable");
            }
        });
    }

    let blocked = admin.fetch_client_tool_blocklist(auth, key_id).await?;
    let enabled = auth.integration_allows_client_declared_tools();
    let original_count = tools.len();
    apply_client_tool_blocklist(tools, &mut body.tool_choice, &blocked, enabled);
    let filtered = tools.len() != original_count;
    let unsatisfied = required_client_tool_unavailable(tools, body.tool_choice.as_ref());
    if filtered || unsatisfied {
        record_client_tool_policy_denial(admin, auth, request_id, body.session_id).await?;
    }
    if unsatisfied {
        return Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed));
    }
    Ok(filtered)
}

pub(super) async fn record_client_tool_policy_denial(
    admin: &Arc<dyn AdminClient>,
    auth: &AuthContext,
    request_id: uuid::Uuid,
    session_id: uuid::Uuid,
) -> Result<()> {
    use crate::tool_approval::audit::{AuditedOutcome, auth_method_label};

    let event = crate::admin::ToolApprovalAuditEvent {
        approval_id: uuid::Uuid::new_v4(),
        request_id,
        action: AuditedOutcome::PolicyDenied.action(),
        user_id: auth.user(),
        session_id: Some(session_id),
        tool_name: Some("client_declared_tool".to_owned()),
        server_name: Some("integration_client".to_owned()),
        auth_method: auth_method_label(auth.auth_method()),
        integration_key_id: auth.integration_key_id(),
        occurred_at: crate::clock::now(),
        refusal_class: Some("tool".to_owned()),
        blocks: None,
        block_limit: None,
    };
    admin.post_tool_approval_audit(event).await.map_err(|_| {
        warn!(%request_id, "client tool policy denial audit could not be queued");
        GatewayError::AdminConsoleUnavailable
    })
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

#[cfg(test)]
mod client_tool_tests {
    use super::*;
    use gateway_core::request_options::{ToolChoice, ToolChoiceMode};

    fn function(name: &str) -> ToolDefinition {
        ToolDefinition {
            r#type: "function".to_owned(),
            function: crate::providers::ToolFunction {
                name: name.to_owned(),
                description: Some("fixture".to_owned()),
                parameters: serde_json::json!({"type": "object"}),
            },
        }
    }

    #[test]
    fn discovery_is_bounded_and_reports_only_distinct_safe_names() {
        let mut tools = vec![
            function("Read_File"),
            function("read_file"),
            function("../unsafe"),
        ];
        tools.extend((0..100).map(|index| function(&format!("tool_{index}"))));
        let names = observed_client_tools(&tools);
        assert_eq!(names.len(), 64);
        assert!(names.contains(&"Read_File".to_owned()));
        assert!(names.contains(&"read_file".to_owned()));
        assert!(!names.iter().any(|name| name.contains('/')));
    }

    fn integration() -> AuthContext {
        let tenant = crate::ids::TenantId::new(Uuid::new_v4());
        let user = crate::ids::UserId::new(Uuid::new_v4());
        AuthContext::integration(
            AuthedUser::from_integration(tenant, user, "fixture".to_owned()),
            crate::admin::ValidatedIntegrationKey {
                key_id: Uuid::new_v4(),
                tenant_id: tenant.to_string(),
                acting_user_id: user.to_string(),
                agent_registration_id: None,
                role_ids: Arc::from([]),
                label: "fixture".to_owned(),
                allowed_model_ids: Arc::from([]),
                rate_limit_rpm: None,
                ip_allowlist: Arc::from([]),
                mcp_server_names: Arc::from([]),
                allow_client_declared_tools: true,
                client_execution_rules: Default::default(),
                plant_canary_tokens: false,
            },
        )
    }

    fn body(choice: serde_json::Value) -> ChatCompletionBody {
        serde_json::from_value(serde_json::json!({
            "session_id": Uuid::new_v4(), "model": "fixture", "messages": [],
            "tools": [{"type": "function", "function": {"name": "read", "parameters": {}}}],
            "tool_choice": choice,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn required_and_named_choices_fail_before_dispatch_and_are_audited() {
        for choice in [
            serde_json::json!("required"),
            serde_json::json!({"type":"function","function":{"name":"read"}}),
        ] {
            let fake = Arc::new(crate::test_support::fake_admin::FakeAdmin {
                client_tool_blocklist: Some(vec!["read".to_owned()]),
                ..Default::default()
            });
            let admin: Arc<dyn AdminClient> = fake.clone();
            let auth = integration();
            let request = Uuid::new_v4();
            let mut body = body(choice);
            body.messages.push(serde_json::from_value(serde_json::json!({
                "role": "assistant", "content": "fixture", "reasoning_content": "fixture continuation"
            })).unwrap());
            assert!(matches!(
                filter_integration_client_tools(&admin, &auth, request, &mut body).await,
                Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed))
            ));
            let events = fake.tool_approval_audits();
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].request_id, request);
            assert_eq!(events[0].integration_key_id, auth.integration_key_id());
            assert_eq!(events[0].session_id, Some(body.session_id));
        }
    }

    #[tokio::test]
    async fn narrowing_waits_for_audit_and_fails_closed_if_it_cannot_be_queued() {
        let admin: Arc<dyn AdminClient> = Arc::new(crate::test_support::fake_admin::FakeAdmin {
            client_tool_blocklist: Some(vec!["read".to_owned()]),
            tool_approval_audit_refused: true,
            ..Default::default()
        });
        assert!(matches!(
            filter_integration_client_tools(
                &admin,
                &integration(),
                Uuid::new_v4(),
                &mut body(serde_json::json!("auto"))
            )
            .await,
            Err(GatewayError::AdminConsoleUnavailable)
        ));
    }

    #[tokio::test]
    async fn fifteen_advertised_tools_with_one_block_keep_fourteen_and_new_tools() {
        let fake = Arc::new(crate::test_support::fake_admin::FakeAdmin {
            client_tool_blocklist: Some(vec!["tool_0".to_owned()]),
            ..Default::default()
        });
        let admin: Arc<dyn AdminClient> = fake.clone();
        let mut request = body(serde_json::json!("auto"));
        request.tools = Some((0..15).map(|i| function(&format!("tool_{i}"))).collect());
        assert!(
            filter_integration_client_tools(&admin, &integration(), Uuid::new_v4(), &mut request)
                .await
                .unwrap()
        );
        assert_eq!(request.tools.as_ref().unwrap().len(), 14);
        request.tools.as_mut().unwrap().push(function("new_tool"));
        assert!(
            !filter_integration_client_tools(&admin, &integration(), Uuid::new_v4(), &mut request)
                .await
                .unwrap()
        );
        assert_eq!(request.tools.unwrap().len(), 15);
    }

    #[tokio::test]
    async fn unavailable_policy_fails_closed() {
        let admin: Arc<dyn AdminClient> =
            Arc::new(crate::test_support::fake_admin::FakeAdmin::default());
        assert!(matches!(
            filter_integration_client_tools(
                &admin,
                &integration(),
                Uuid::new_v4(),
                &mut body(serde_json::json!("auto"))
            )
            .await,
            Err(GatewayError::AdminConsoleUnavailable)
        ));
    }

    #[test]
    fn disabled_client_tools_deny_every_declaration() {
        let mut tools = vec![function("read")];
        let mut choice = Some(ToolChoice::Mode(ToolChoiceMode::Auto));
        assert!(apply_client_tool_blocklist(
            &mut tools,
            &mut choice,
            &[],
            false
        ));
        assert!(tools.is_empty());
        assert!(choice.is_none());
    }

    #[test]
    fn unblock_restores_case_sensitive_tools_and_duplicates_are_removed() {
        let mut tools = vec![function("read"), function("Read"), function("read")];
        let mut choice = None;
        assert!(apply_client_tool_blocklist(
            &mut tools,
            &mut choice,
            &["read".to_owned()],
            true
        ));
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].function.name, "Read");
        tools.push(function("read"));
        assert!(!apply_client_tool_blocklist(
            &mut tools,
            &mut choice,
            &[],
            true
        ));
        assert_eq!(tools.len(), 2);
    }

    #[test]
    fn keeps_allowed_functions_and_refuses_a_forced_blocked_choice() {
        let mut tools = vec![
            function("Read_File"),
            function("read_file"),
            function("write_file"),
        ];
        let mut choice = Some(ToolChoice::named("write_file"));
        let allow = vec!["read_file".to_owned(), "write_file".to_owned()];
        assert!(apply_client_tool_blocklist(
            &mut tools,
            &mut choice,
            &allow,
            true
        ));
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].function.name, "Read_File");
        assert!(required_client_tool_unavailable(&tools, choice.as_ref()));
    }

    #[tokio::test]
    async fn blocking_write_keeps_unblocked_read_and_auto_choice() {
        let fake = Arc::new(crate::test_support::fake_admin::FakeAdmin {
            client_tool_blocklist: Some(vec!["write".to_owned()]),
            ..Default::default()
        });
        let admin: Arc<dyn AdminClient> = fake.clone();
        let mut request = body(serde_json::json!("auto"));
        request.tools.as_mut().unwrap().push(function("write"));
        assert!(
            filter_integration_client_tools(&admin, &integration(), Uuid::new_v4(), &mut request)
                .await
                .unwrap()
        );
        assert_eq!(
            request
                .tools
                .unwrap()
                .iter()
                .map(|tool| tool.function.name.as_str())
                .collect::<Vec<_>>(),
            vec!["read"]
        );
        assert_eq!(
            request.tool_choice,
            Some(ToolChoice::Mode(ToolChoiceMode::Auto))
        );
        assert_eq!(fake.tool_approval_audits().len(), 1);
    }

    #[tokio::test]
    async fn deny_only_policy_allows_plain_chat_without_a_forced_tool_choice() {
        let admin: Arc<dyn AdminClient> = Arc::new(crate::test_support::fake_admin::FakeAdmin {
            client_tool_blocklist: Some(vec!["read".to_owned()]),
            ..Default::default()
        });
        let mut request = body(serde_json::json!("auto"));
        assert!(
            filter_integration_client_tools(&admin, &integration(), Uuid::new_v4(), &mut request)
                .await
                .unwrap()
        );
        assert!(request.tools.unwrap().is_empty());
        assert!(request.tool_choice.is_none());
    }

    #[test]
    fn blocking_every_tool_does_not_silently_downgrade_a_required_tool() {
        let mut tools = vec![function("write_file")];
        let mut choice = Some(ToolChoice::Mode(ToolChoiceMode::Required));
        let allow = vec!["write_file".to_owned()];
        assert!(apply_client_tool_blocklist(
            &mut tools,
            &mut choice,
            &allow,
            true
        ));
        assert!(tools.is_empty());
        assert!(required_client_tool_unavailable(&tools, choice.as_ref()));
    }
}
