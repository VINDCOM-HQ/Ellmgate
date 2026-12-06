use super::*;
use crate::usage_delivery::IDEMPOTENCY_KEY_HEADER;

pub(super) fn mcp_access_path(auth: &AuthContext, persona_name: &str) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    let persona = persona_name.trim();
    if !persona.is_empty() {
        query.append_pair("personaName", persona);
    }
    if let Some(key_id) = auth.integration_key_id() {
        query.append_pair("integrationAccessKeyId", &key_id.to_string());
    }
    let query = query.finish();
    if query.is_empty() {
        "/mcp-access".to_string()
    } else {
        format!("/mcp-access?{query}")
    }
}

impl HttpAdminClient {
    pub(super) async fn check_quota_http(
        &self,
        auth: &AuthContext,
        model: &str,
    ) -> Result<QuotaCheck> {
        if let Some(outbox) = &self.outbox {
            outbox.admission(auth.tenant()).await?;
        }
        let url = self.console_url(
            auth.tenant(),
            &format!("/users/{}/quota/checks", auth.user()),
        )?;
        let response = self
            .apply_scope_headers(self.http.post(&url), auth)
            .json(&QuotaCheckRequest { model_id: model })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        let status = response.status();
        if status == reqwest::StatusCode::FORBIDDEN {
            let body = response.bytes().await.unwrap_or_default();
            return match ellmgate_engine_api::errors::ErrorResponse::decode(&body) {
                Some(refusal) if refusal.code() == crate::quota::ACCOUNT_SUSPENDED_CODE => {
                    Ok(QuotaCheck {
                        allowed: false,
                        code: Some(gateway_core::admin::QuotaRefusalCode::AccountSuspended),
                        ..QuotaCheck::default()
                    })
                }
                _ => Err(GatewayError::AdminConsoleUnavailable),
            };
        }
        if !status.is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<QuotaCheck>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("quota parse: {e}")))
    }

    pub(super) async fn record_usage_http(&self, record: UsageRecord) -> Result<()> {
        self.outbox
            .as_ref()
            .ok_or(GatewayError::AdminConsoleUnavailable)?
            .enqueue(record)
            .await
    }

    pub(super) async fn open_provisional_usage_http(
        &self,
        usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> Result<()> {
        self.scoped_outbox(usage.record.tenant_id)?
            .open_provisional(usage)
            .await
    }

    pub(super) async fn checkpoint_provisional_usage_http(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
        received_completion_chars: u64,
    ) -> Result<()> {
        self.scoped_outbox(tenant)?
            .checkpoint_provisional(user, key, received_completion_chars)
            .await
    }

    pub(super) async fn mark_provisional_settled_http(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
    ) -> Result<()> {
        self.scoped_outbox(tenant)?
            .mark_provisional_settled(user, key)
            .await
    }

    pub(super) async fn discard_provisional_usage_http(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
    ) -> Result<()> {
        self.scoped_outbox(tenant)?
            .discard_provisional(user, key)
            .await
    }

    pub(super) async fn finalize_provisional_settlement_http(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
        input_tokens: u64,
        output_tokens: u64,
    ) -> Result<()> {
        self.scoped_outbox(tenant)?
            .finalize_provisional_settlement(user, key, input_tokens, output_tokens)
            .await
    }

    pub(super) async fn finalize_usage_http(&self, record: UsageRecord) -> Result<()> {
        self.scoped_outbox(record.tenant_id)?.finalize(record).await
    }

    pub(super) async fn record_dlp_event_http(
        &self,
        record: crate::admin::DlpEventRecord,
    ) -> Result<()> {
        let url = format!("{}/internal/v1/gateway/dlp-events", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&record)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "dlp event post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(status = %response.status(), "dlp event rejected by admin-console");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "dlp-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn record_request_log_http(&self, record: RequestLogRecord) -> Result<()> {
        let url = format!("{}/internal/v1/gateway/request-logs", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&record)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "request log post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        let status = response.status();
        if ingest_accepted(status) {
            return read_reply::<DataEnvelope<AcceptedCount>>(response, "request-logs")
                .await
                .map(|_| ());
        }
        if status == reqwest::StatusCode::FORBIDDEN {
            let body = response.bytes().await.unwrap_or_default();
            if crate::console_refusal::is_licence_refusal_body(&body) {
                return Err(GatewayError::Forbidden(
                    crate::error::ForbiddenReason::License,
                ));
            }
        }
        warn!(status = %status, "request log rejected by admin-console");
        Err(GatewayError::AdminConsoleUnavailable)
    }

    pub(super) async fn post_trace_spans_http(&self, batch: TraceSpanBatch) -> Result<()> {
        if batch.spans.is_empty() {
            return Ok(());
        }
        let url = format!("{}/internal/v1/gateway/trace-spans", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&batch)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "trace span post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(status = %response.status(), "trace span post rejected by admin-console");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "trace-spans")
            .await
            .map(|_| ())
    }

    pub(super) async fn attachment_policy_http(
        &self,
        tenant: TenantId,
    ) -> Result<AttachmentPolicy> {
        let url = self.console_url(tenant, "/attachment-policy")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<AttachmentPolicy>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("attachment-policy parse: {e}")))
    }

    pub(super) async fn web_access_policy_http(&self, tenant: TenantId) -> Result<WebAccessPolicy> {
        let url = self.console_url(tenant, "/web-access-policy")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let envelope: DataEnvelope<WebAccessPolicy> = response
            .json()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        Ok(envelope.data)
    }

    pub(super) async fn language_policy_http(
        &self,
        tenant: TenantId,
    ) -> Result<LanguagePolicyManaged> {
        let url = self.console_url(tenant, "/language-policy")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let envelope: DataEnvelope<LanguagePolicyManaged> = response
            .json()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        Ok(envelope.data)
    }

    pub(super) async fn context_policy_http(
        &self,
        tenant: TenantId,
    ) -> Result<ContextPolicyManaged> {
        let url = self.console_url(tenant, "/context-policy")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let envelope: DataEnvelope<ContextPolicyManaged> = response
            .json()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        Ok(envelope.data)
    }

    pub(super) async fn web_category_pack_http(&self, sha256: &str) -> Result<Vec<u8>> {
        if !crate::web::category_pack::is_sha256_hex(sha256) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let url = format!(
            "{}/internal/v1/gateway/web-category-packs/{}",
            self.base_url, sha256,
        );
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            warn!(
                status = response.status().as_u16(),
                "web category pack fetch was refused"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let limit = ellmgate_web_category_pack::MAX_PACK_BYTES;
        if response
            .content_length()
            .is_some_and(|length| usize::try_from(length).map_or(true, |length| length > limit))
        {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        crate::web::fetch::read_capped(response, limit)
            .await
            .ok()
            .filter(|body| !body.truncated)
            .map(|body| body.bytes)
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    pub(super) async fn post_web_access_events_http(
        &self,
        tenant: TenantId,
        events: &[WebAccessEvent],
    ) -> Result<()> {
        let url = self.console_url(tenant, "/web-access-events")?;
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&EventBatch { events })
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "web access events post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        let status = response.status();
        if let Some(failure) =
            crate::web::event_delivery::EventPostFailure::from_status(status.as_u16())
        {
            warn!(
                status = status.as_u16(),
                count = events.len(),
                "{}",
                failure.description()
            );
            return Err(match failure {
                crate::web::event_delivery::EventPostFailure::InvalidBatch => {
                    GatewayError::BadRequest("web access event batch rejected as invalid".into())
                }
                _ => GatewayError::AdminConsoleUnavailable,
            });
        }
        let rejected = response
            .json::<DataEnvelope<EntryAcceptance>>()
            .await
            .map(|body| body.data.rejected.len())
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if rejected > 0 {
            warn!(
                rejected,
                count = events.len(),
                "admin-console stored the web access event batch but rejected some events"
            );
        }
        Ok(())
    }

    pub(super) async fn post_device_refusals_http(
        &self,
        events: &[gateway_core::device_refusal::DeviceRefusalEvent],
    ) -> Result<()> {
        let url = format!("{}/internal/v1/gateway/device-refusals", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&EventBatch { events })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = response.status().as_u16(),
                count = events.len(),
                "admin-console refused the device refusal audit batch"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<PartialAcceptance>>(response, "device-refusals")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_device_heartbeat_http(
        &self,
        heartbeat: &gateway_core::device_heartbeat::DeviceAuditHeartbeat,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/device-refusals/heartbeats",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(heartbeat)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = response.status().as_u16(),
                "admin-console refused the device refusal heartbeat"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "device-refusals/heartbeats")
            .await
            .map(|_| ())
    }

    pub(super) async fn resolve_skills_http(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<SkillContent>> {
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let url = self.console_url(tenant, "/skills/resolutions")?;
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
            .json::<DataEnvelope<SkillsResolveResponse>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("skills parse: {e}")))?;
        Ok(body.skills)
    }

    pub(super) async fn resolve_mcp_servers_http(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedMcpServer>> {
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let url = self.console_url(tenant, "/mcp-servers/resolutions")?;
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
            .json::<DataEnvelope<McpServersResolveResponse>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("mcp resolve parse: {e}")))?;
        Ok(body.servers)
    }

    pub(super) async fn fetch_mcp_access_http(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<ResolvedMcpAccess> {
        let url = self.console_url(auth.tenant(), &mcp_access_path(auth, persona_name))?;
        let request = self.apply_scope_headers(self.http.get(&url), auth);
        let response = request.send().await.map_err(|e| {
            warn!(error = %e, "admin-console mcp-access fetch failed");
            GatewayError::AdminConsoleUnavailable
        })?;
        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console mcp-access non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let body: DataEnvelope<ResolvedMcpAccess> = response.json().await.map_err(|e| {
            warn!(error = %e, "admin-console mcp-access parse failed");
            GatewayError::AdminConsoleUnavailable
        })?;
        Ok(body.data)
    }

    pub(super) async fn submit_observed_mcp_catalogue_http(
        &self,
        tenant: TenantId,
        mcp_server_id: &str,
        submission: &ObservedMcpCatalogueSubmission,
    ) -> Result<()> {
        self.require_deployment_tenant(tenant)?;
        let url = format!(
            "{}{}",
            self.base_url,
            observed_mcp_catalogue_path(mcp_server_id)
        );
        let response = crate::request_correlation::house(self.http.put(&url))
            .header("authorization", self.bearer())
            .json(submission)
            .send()
            .await
            .map_err(|error| {
                warn!(error = %error, "observed mcp catalogue submission failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !response.status().is_success() {
            warn!(
                status = %response.status(),
                "observed mcp catalogue submission rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<ObservedCatalogue>>(response, "observed-catalogue")
            .await
            .map(|_| ())
    }
}
