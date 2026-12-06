use super::*;

pub(super) async fn read_reply<T: serde::de::DeserializeOwned>(
    response: reqwest::Response,
    route: &'static str,
) -> Result<T> {
    response.json::<T>().await.map_err(|error| {
        warn!(route, error = %error, "admin console reply does not match the internal contract");
        GatewayError::AdminConsoleUnavailable
    })
}

pub(super) fn fresh_ingest_key() -> String {
    uuid::Uuid::now_v7().to_string()
}

pub(super) fn ingest_accepted(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::ACCEPTED || status == reqwest::StatusCode::OK
}

pub(super) fn task_stream_read_error(error: reqwest::Error) -> GatewayError {
    if error.is_timeout() {
        return GatewayError::Internal(anyhow::anyhow!(
            "task stream timed out after {} seconds",
            REQUEST_TIMEOUT.as_secs()
        ));
    }
    if error.is_decode() {
        return GatewayError::Internal(anyhow::anyhow!(
            "task stream interrupted while reading from admin console"
        ));
    }
    GatewayError::Internal(anyhow::anyhow!("task stream read: {error}"))
}

pub(crate) const AGENT_TOOL_NOT_FOUND_MESSAGE: &str = "The admin console does not offer this tool.";
pub(crate) const AGENT_TOOL_FORBIDDEN_MESSAGE: &str =
    "This tool is not permitted for the current persona.";
pub(crate) const AGENT_TOOL_INVALID_MESSAGE: &str = "The admin console refused the tool arguments.";
pub(crate) const AGENT_TOOL_REFUSED_MESSAGE: &str = "The admin console refused the tool call.";

pub(super) fn agent_tool_refusal(status: reqwest::StatusCode, code: Option<&str>) -> GatewayError {
    let Some(code) = code.filter(|_| !status.is_server_error()) else {
        return GatewayError::AdminConsoleUnavailable;
    };
    let message = match code {
        "not_found" => AGENT_TOOL_NOT_FOUND_MESSAGE,
        "forbidden" => AGENT_TOOL_FORBIDDEN_MESSAGE,
        "invalid_request" => AGENT_TOOL_INVALID_MESSAGE,
        _ => AGENT_TOOL_REFUSED_MESSAGE,
    };
    GatewayError::Internal(anyhow::anyhow!(message))
}

pub(super) async fn agent_tool_rejection(
    response: reqwest::Response,
    route: &'static str,
) -> GatewayError {
    let status = response.status();
    let (_, header_code) = reply_status_and_code(&response);
    let body = read_body_capped(response, MAX_AGENT_TOOL_ERROR_BODY_BYTES)
        .await
        .unwrap_or_default();
    let code = ellmgate_engine_api::errors::error_code_of(header_code.as_deref(), &body);
    warn!(
        route,
        status = status.as_u16(),
        code = code.as_deref().unwrap_or("none"),
        "admin console refused the agent tool call"
    );
    agent_tool_refusal(status, code.as_deref())
}

pub(super) fn policy_prompt_within_limit(prompt: &str) -> Result<()> {
    if crate::utf16_limits::utf16_len(prompt) > MAX_POLICY_PROMPT_UTF16_UNITS {
        return Err(GatewayError::PromptTooLargeForPolicy);
    }
    Ok(())
}

pub(super) fn agent_tool_arguments_within_limit(arguments: &str) -> Result<()> {
    if crate::utf16_limits::utf16_len(arguments) > MAX_AGENT_TOOL_ARGUMENT_UTF16_UNITS {
        return Err(GatewayError::Internal(anyhow::anyhow!(
            "Tool arguments are too large (at most {MAX_AGENT_TOOL_ARGUMENT_UTF16_UNITS} characters)"
        )));
    }
    Ok(())
}

impl HttpAdminClient {
    pub fn new(config: &Config) -> std::result::Result<Self, reqwest::Error> {
        let http = crate::outbound::client_builder()
            .default_headers(console_default_headers())
            .timeout(std::time::Duration::from_secs(15))
            .connect_timeout(std::time::Duration::from_secs(5))
            .pool_idle_timeout(std::time::Duration::from_secs(30))
            .pool_max_idle_per_host(4)
            .build()?;
        Ok(Self {
            base_url: config.admin_console_url.trim_end_matches('/').to_string(),
            service_token: config.gateway_to_console_token.clone(),
            deployment_tenant: None,
            http,
            outbox: None,
        })
    }

    pub(super) fn require_deployment_tenant(&self, tenant: TenantId) -> Result<()> {
        let deployment = self
            .deployment_tenant
            .ok_or(GatewayError::AdminConsoleUnavailable)?;
        if deployment != tenant {
            warn!(
                "refusing an admin console call scoped to a tenant other than the deployment tenant"
            );
            return Err(GatewayError::Unauthenticated);
        }
        Ok(())
    }

    pub(super) fn console_url(&self, tenant: TenantId, path: &str) -> Result<String> {
        self.require_deployment_tenant(tenant)?;
        Ok(format!("{}{CONSOLE_INTERNAL_PREFIX}{path}", self.base_url))
    }

    pub(super) fn bearer(&self) -> String {
        format!("Bearer {}", self.service_token.expose_secret())
    }

    pub(super) fn groups_header(groups: &[String]) -> String {
        groups.join(",")
    }

    pub(super) fn role_ids_header(role_ids: &[uuid::Uuid]) -> String {
        role_ids
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",")
    }

    pub(super) fn scoped_outbox(
        &self,
        tenant: TenantId,
    ) -> Result<&crate::usage_outbox::UsageOutbox> {
        let outbox = self
            .outbox
            .as_deref()
            .ok_or(GatewayError::AdminConsoleUnavailable)?;
        if outbox.tenant() != tenant {
            return Err(GatewayError::Unauthenticated);
        }
        Ok(outbox)
    }

    pub(super) fn apply_scope_headers(
        &self,
        req: reqwest::RequestBuilder,
        auth: &AuthContext,
    ) -> reqwest::RequestBuilder {
        apply_scope_headers_with_bearer(req, auth, &self.bearer())
    }
}

fn console_default_headers() -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    if let Ok(value) =
        reqwest::header::HeaderValue::from_str(&crate::request_correlation::client_header())
    {
        headers.insert(ellmgate_engine_api::version::CLIENT_HEADER, value);
    }
    headers
}

pub(super) fn apply_scope_headers_with_bearer(
    req: reqwest::RequestBuilder,
    auth: &AuthContext,
    bearer: &str,
) -> reqwest::RequestBuilder {
    let req = crate::request_correlation::house(req);
    if auth.acting_role_ids().is_empty() {
        req.header("authorization", bearer)
            .header(
                "x-user-groups",
                HttpAdminClient::groups_header(auth.groups()),
            )
            .header("x-user-subject", auth.user().to_string())
    } else {
        req.header("authorization", bearer)
            .header(
                "x-ellmgate-acting-role-ids",
                HttpAdminClient::role_ids_header(auth.acting_role_ids()),
            )
            .header("x-user-subject", auth.user().to_string())
    }
}

pub(super) fn integration_model_refs_are_header_safe(model_ids: &[String]) -> bool {
    model_ids.iter().all(|model_id| {
        !model_id.is_empty()
            && !model_id
                .chars()
                .any(|character| character == ',' || character.is_control())
    })
}
