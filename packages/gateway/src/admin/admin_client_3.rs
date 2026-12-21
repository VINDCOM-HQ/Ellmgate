use super::*;

#[cfg(test)]
#[path = "advisor_config_http_tests.rs"]
mod advisor_config_http_tests;

pub(super) async fn fetch_advisor_config(
    http: &reqwest::Client,
    url: &str,
    bearer: &str,
    auth: &AuthContext,
) -> Result<AdvisorConfigManaged> {
    let response = apply_scope_headers_with_bearer(http.get(url), auth, bearer)
        .send()
        .await
        .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
    if !response.status().is_success() {
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    response
        .json::<DataEnvelope<_>>()
        .await
        .map(|wire| wire.data)
        .map_err(|e| GatewayError::Internal(anyhow::anyhow!("advisor-config parse: {e}")))
}

impl HttpAdminClient {
    pub(super) async fn resolve_declarative_plugins_http(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>> {
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let url = self.console_url(tenant, "/declarative-plugins/resolutions")?;
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .json(&NamesRequest { names })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data: body } = response
            .json::<DataEnvelope<DeclarativePluginsResolveResponse>>()
            .await
            .map_err(|e| {
                GatewayError::Internal(anyhow::anyhow!("declarative resolve parse: {e}"))
            })?;
        Ok(body.plugins)
    }

    pub(super) async fn system_instructions_http(&self, tenant: TenantId) -> Result<Vec<String>> {
        let url = self.console_url(tenant, "/instructions")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data: body } = response
            .json::<DataEnvelope<InstructionsResponse>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("instructions parse: {e}")))?;
        Ok(body.instructions)
    }

    pub(super) async fn advisor_config_http(
        &self,
        auth: &AuthContext,
    ) -> Result<AdvisorConfigManaged> {
        let url = self.console_url(auth.tenant(), "/advisor-config")?;
        fetch_advisor_config(&self.http, &url, &self.bearer(), auth).await
    }

    pub(super) async fn dlp_config_http(&self, tenant: TenantId) -> Result<DlpConfigManaged> {
        let url = self.console_url(tenant, "/dlp-config")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<_>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("dlp-config parse: {e}")))
    }

    pub(super) async fn chat_providers_http(
        &self,
        authed: &AuthedUser,
    ) -> Result<Vec<ConsoleChatProvider>> {
        let url = self.console_url(
            authed.tenant(),
            &format!("/users/{}/chat-providers", authed.user()),
        )?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .header("x-user-groups", Self::groups_header(authed.groups()))
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console chat-providers fetch failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console chat-providers non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<Vec<ConsoleChatProvider>>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("chat-providers parse: {e}")))
    }

    pub(super) async fn selectable_personas_http(
        &self,
        authed: &AuthedUser,
    ) -> Result<Vec<SelectablePersona>> {
        let url = self.console_url(authed.tenant(), "/personas?selectable=true")?;
        let personas = self.personas_http(&url).await?;
        Ok(personas.into_iter().map(SelectablePersona::from).collect())
    }

    pub(super) async fn list_skills_http(&self, authed: &AuthedUser) -> Result<SkillSummaries> {
        let url = self.console_url(authed.tenant(), "/skills")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console skills listing failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console skills non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("skills parse: {e}")))
    }

    pub(super) async fn list_commands_http(&self, authed: &AuthedUser) -> Result<ManagedCommands> {
        let url = self.console_url(authed.tenant(), "/commands")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console commands listing failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console commands non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("commands parse: {e}")))
    }

    pub(super) async fn list_declarative_plugins_http(
        &self,
        authed: &AuthedUser,
    ) -> Result<DeclarativePluginSummaries> {
        let url = self.console_url(authed.tenant(), "/declarative-plugins")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console declarative-plugins listing failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("declarative-plugins parse: {e}")))
    }

    pub(super) async fn fetch_tool_policy_http(&self, auth: &AuthContext) -> Result<ToolPolicy> {
        let url = self.console_url(
            auth.tenant(),
            &format!("/users/{}/tool-policy", auth.user()),
        )?;
        let response = self
            .apply_scope_headers(self.http.get(&url), auth)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console tool-policy fetch failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console tool-policy non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data } =
            response
                .json::<DataEnvelope<ToolPolicy>>()
                .await
                .map_err(|e| {
                    warn!(error = %e, "admin-console tool-policy parse failed");
                    GatewayError::AdminConsoleUnavailable
                })?;
        Ok(data)
    }

    pub(super) async fn fetch_agent_tools_http(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<Vec<ManagedAgentTool>> {
        let url = self.console_url(
            auth.tenant(),
            &format!(
                "/users/{}/agent-tools?personaName={}",
                auth.user(),
                urlencoding::encode(persona_name.trim())
            ),
        )?;
        let response = self
            .apply_scope_headers(self.http.get(&url), auth)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console agent-tools fetch failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console agent-tools non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data: tools } = response
            .json::<DataEnvelope<Vec<AgentToolDefinition>>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("agent-tools parse: {e}")))?;
        Ok(tools
            .into_iter()
            .map(|tool| ManagedAgentTool {
                name: tool.function.name,
                description: tool.function.description,
                parameters: serde_json::Value::Object(tool.function.parameters),
                policy_rules: tool.policy_rules,
            })
            .collect())
    }

    pub(super) async fn fetch_mcp_tool_allowlist_http(
        &self,
        auth: &AuthContext,
        integration_access_key_id: uuid::Uuid,
        client_tools: bool,
    ) -> Result<Option<Vec<String>>> {
        let url = self.console_url(
            auth.tenant(),
            &format!(
                "/integration-access-keys/{}/mcp-allowlist",
                integration_access_key_id
            ),
        )?;
        let request = self.apply_scope_headers(self.http.get(&url), auth);
        let request = if client_tools {
            request.query(&[("capabilityKind", "client_function")])
        } else {
            request
        };
        let response = request.send().await.map_err(|e| {
            warn!(error = %e, "admin-console mcp-allowlist fetch failed");
            GatewayError::AdminConsoleUnavailable
        })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console mcp-allowlist non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let body: DataEnvelope<McpToolAllowlist> = response.json().await.map_err(|e| {
            warn!(error = %e, "admin-console mcp-allowlist parse failed");
            GatewayError::AdminConsoleUnavailable
        })?;
        if client_tools {
            return client_tool_blocks(body.data).map(Some);
        }
        Ok(Some(
            body.data
                .allowlist_entries
                .into_iter()
                .filter(|entry| !entry.trim().is_empty())
                .collect(),
        ))
    }

    pub(super) async fn reserve_integration_budget_http(
        &self,
        auth: &AuthContext,
        request: &IntegrationBudgetReserve,
    ) -> Result<BudgetDecision> {
        if let Some(outbox) = &self.outbox {
            outbox.admission(auth.tenant()).await?;
        }
        let url = match auth.integration_key_id() {
            Some(key_id) => self.console_url(
                auth.tenant(),
                &format!("/integration-access-keys/{}/budget-reservations", key_id),
            )?,
            None => self.console_url(
                auth.tenant(),
                &format!("/users/{}/quota/reservations", auth.user()),
            )?,
        };
        let response = self
            .apply_scope_headers(self.http.post(url), auth)
            .header("idempotency-key", request.idempotency_key.to_string())
            .json(request)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        let (status, code) = reply_status_and_code(&response);
        let body = response
            .bytes()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        BudgetDecision::from_reply(status, code.as_deref(), &body)
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    pub(super) async fn settle_integration_budget_http(
        &self,
        auth: &AuthContext,
        request: &IntegrationBudgetSettle,
    ) -> Result<BudgetSettlement> {
        if let Some(outbox) = &self.outbox {
            outbox.admission(auth.tenant()).await?;
        }
        let url = match auth.integration_key_id() {
            Some(key_id) => self.console_url(
                auth.tenant(),
                &format!("/integration-access-keys/{}/budget-settlements", key_id),
            )?,
            None => self.console_url(
                auth.tenant(),
                &format!("/users/{}/quota/settlements", auth.user()),
            )?,
        };
        let response = self
            .apply_scope_headers(self.http.post(url), auth)
            .json(request)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        let (status, code) = reply_status_and_code(&response);
        if status >= 500 {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let body = response
            .bytes()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        Ok(BudgetSettlement::from_reply(status, code.as_deref(), &body))
    }

    pub(super) async fn call_agent_tool_http(
        &self,
        auth: &AuthContext,
        tool: &str,
        arguments: &str,
        persona_name: &str,
        provider_id: Option<&str>,
        model_id: Option<&str>,
    ) -> Result<String> {
        agent_tool_arguments_within_limit(arguments)?;
        let url = self.console_url(
            auth.tenant(),
            &format!("/users/{}/agent-tools/calls", auth.user()),
        )?;
        let payload =
            AgentToolCallRequest::new(tool, arguments, persona_name, provider_id, model_id);
        let response = self
            .apply_scope_headers(self.http.post(&url), auth)
            .json(&payload)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, tool = %tool, "admin-console agent-tool call failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            return Err(agent_tool_rejection(response, "gateway.users.agentTools.call").await);
        }
        let DataEnvelope { data: body } = response
            .json::<DataEnvelope<AgentToolCallResponse>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("agent-tool call parse: {e}")))?;
        Ok(body.output)
    }

    pub(super) async fn resolve_agent_task_plan_http(
        &self,
        auth: &AuthContext,
        request: &AgentTaskResolutionRequest<'_>,
    ) -> Result<AgentTaskPlan> {
        agent_tool_arguments_within_limit(request.arguments)?;
        let url = self.console_url(
            auth.tenant(),
            &format!("/users/{}/agent-tools/task-resolutions", auth.user()),
        )?;
        let response = self
            .apply_scope_headers(self.http.post(&url), auth)
            .json(request)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console task resolution failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            return Err(
                agent_tool_rejection(response, "gateway.users.agentTools.taskResolution").await,
            );
        }
        let DataEnvelope { data } = read_reply::<DataEnvelope<AgentTaskPlan>>(
            response,
            "gateway.users.agentTools.taskResolution",
        )
        .await?;
        Ok(data)
    }

    pub(super) async fn register_session_export_http(
        &self,
        request: &gateway_core::session_export::SessionExportRegisterRequest,
    ) -> Result<gateway_core::session_export::SessionExportRegistration> {
        session_export_http::register(self.console_endpoint(self.bearer()), request).await
    }

    pub(super) async fn authorize_session_export_http(
        &self,
        export_id: uuid::Uuid,
        viewer: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAuthorization>> {
        session_export_http::authorize(self.console_endpoint(self.bearer()), export_id, viewer)
            .await
    }

    pub(super) async fn delete_session_export_http(
        &self,
        export_id: uuid::Uuid,
        actor: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<gateway_core::session_export::SessionExportDeletion> {
        session_export_http::delete(self.console_endpoint(self.bearer()), export_id, actor).await
    }

    pub(super) async fn session_export_audience_http(
        &self,
        caller_authorization: &str,
        query: &str,
    ) -> Result<gateway_core::session_export::ShareAudienceResponse> {
        session_export_http::audience(
            self.console_endpoint(caller_authorization.to_string()),
            query,
        )
        .await
    }

    pub(super) async fn session_export_access_http(
        &self,
        export_id: uuid::Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAudienceView>> {
        session_export_http::access(self.console_endpoint(self.bearer()), export_id, owner).await
    }

    pub(super) async fn update_session_export_access_http(
        &self,
        export_id: uuid::Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
        audience: &gateway_core::session_export::ShareGrants,
    ) -> Result<gateway_core::session_export::SessionExportAudienceChange> {
        session_export_http::update_access(
            self.console_endpoint(self.bearer()),
            export_id,
            owner,
            audience,
        )
        .await
    }

    pub(super) async fn session_export_policy_http(
        &self,
        caller_authorization: &str,
    ) -> Result<gateway_core::session_export::SharePolicySummary> {
        session_export_http::policy(self.console_endpoint(caller_authorization.to_string())).await
    }
}

pub(crate) fn reply_status_and_code(response: &reqwest::Response) -> (u16, Option<String>) {
    let code = response
        .headers()
        .get(ellmgate_engine_api::errors::ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    (response.status().as_u16(), code)
}

fn client_tool_blocks(data: McpToolAllowlist) -> Result<Vec<String>> {
    if data.policy_version != "client-tool-blocklist-v1" || !data.allowlist_entries.is_empty() {
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    let blocked = data
        .blocklist_entries
        .ok_or(GatewayError::AdminConsoleUnavailable)?;
    if blocked.iter().any(|name| {
        name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    }) {
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    Ok(blocked)
}

#[cfg(test)]
mod client_tool_blocklist_contract_tests {
    use super::*;

    fn policy(version: &str, blocked: Option<Vec<&str>>) -> McpToolAllowlist {
        McpToolAllowlist {
            empty: false,
            policy_version: version.to_owned(),
            allowlist_entries: vec![],
            blocklist_entries: blocked.map(|names| names.into_iter().map(str::to_owned).collect()),
        }
    }

    #[test]
    fn exact_blocks_are_read_without_confusing_them_with_grants() {
        assert_eq!(
            client_tool_blocks(policy(
                "client-tool-blocklist-v1",
                Some(vec!["write", "Write"])
            ))
            .unwrap(),
            vec!["write", "Write"]
        );
        assert!(
            client_tool_blocks(policy("client-tool-blocklist-v1", Some(vec![])))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn incompatible_or_incomplete_policy_is_unavailable() {
        for value in [
            policy("client-tool-allowlist-v1", Some(vec![])),
            policy("client-tool-blocklist-v1", None),
            policy("client-tool-blocklist-v1", Some(vec!["../write"])),
        ] {
            assert!(matches!(
                client_tool_blocks(value),
                Err(GatewayError::AdminConsoleUnavailable)
            ));
        }
        let mut mixed = policy("client-tool-blocklist-v1", Some(vec![]));
        mixed.allowlist_entries.push("read".into());
        assert!(client_tool_blocks(mixed).is_err());
    }
}
