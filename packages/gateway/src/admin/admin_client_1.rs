use super::*;
use crate::error::BadRequestInfo;
use gateway_core::service_refusal::ServiceRefusal;

pub(super) fn integration_key_status(status: reqwest::StatusCode) -> Result<()> {
    match status.as_u16() {
        200..=299 => Ok(()),
        404 => Err(GatewayError::Unauthenticated),
        _ => Err(GatewayError::AdminConsoleUnavailable),
    }
}

fn integration_key_validation_status(
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
) -> Result<()> {
    if status == reqwest::StatusCode::FORBIDDEN
        && error_code(headers) == Some(super::session_export_http::USER_DISABLED_CODE)
    {
        return Err(GatewayError::Forbidden(
            crate::error::ForbiddenReason::UserDisabled,
        ));
    }
    integration_key_status(status)
}

use crate::usage_delivery::IDEMPOTENCY_KEY_HEADER;
const SUBJECT_IDENTITY_UNRESOLVED: &str = "subject_identity_unresolved";
const IDEMPOTENCY_KEY_REUSED: ServiceRefusal = ServiceRefusal::new(
    reqwest::StatusCode::CONFLICT,
    "idempotency_key_reused",
    "This Idempotency-Key was already used for a different request.",
);
pub(super) const SELF_ROTATION_FORBIDDEN: ServiceRefusal = ServiceRefusal::new(
    reqwest::StatusCode::FORBIDDEN,
    "forbidden",
    "Self rotation is not enabled for this credential.",
);
const ROTATION_CONFLICT: ServiceRefusal = ServiceRefusal::new(
    reqwest::StatusCode::CONFLICT,
    "rotation_in_progress",
    "The previous token is still in its overlap window.",
);

pub(super) fn self_rotation_status(
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
) -> Result<()> {
    match status.as_u16() {
        200 | 201 => Ok(()),
        400 => Err(GatewayError::BadRequest(BadRequestInfo::new(
            "the rotation request is not valid",
        ))),
        403 => Err(GatewayError::Refused(SELF_ROTATION_FORBIDDEN)),
        401 | 404 => Err(GatewayError::Unauthenticated),
        409 if error_code(headers) == Some(IDEMPOTENCY_KEY_REUSED.code()) => {
            Err(GatewayError::Refused(IDEMPOTENCY_KEY_REUSED))
        }
        409 => Err(GatewayError::Refused(ROTATION_CONFLICT)),
        _ => Err(GatewayError::AdminConsoleUnavailable),
    }
}

fn error_code(headers: &reqwest::header::HeaderMap) -> Option<&str> {
    headers
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
}

async fn principal_refusal(response: reqwest::Response) -> GatewayError {
    let code = response.bytes().await.ok().and_then(|body| {
        ellmgate_engine_api::errors::ErrorResponse::decode(&body).map(|refusal| refusal.error.code)
    });
    match code.as_deref() {
        Some(super::session_export_http::USER_DISABLED_CODE) => {
            GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled)
        }
        Some(super::session_export_http::TENANT_DISABLED_CODE) => {
            GatewayError::Forbidden(crate::error::ForbiddenReason::TenantDisabled)
        }
        other => {
            warn!(code = ?other, "admin console refused the principal with an unknown code");
            GatewayError::AdminConsoleUnavailable
        }
    }
}

async fn unresolved_subject(response: reqwest::Response) -> Result<Option<uuid::Uuid>> {
    let code = response.bytes().await.ok().and_then(|body| {
        ellmgate_engine_api::errors::ErrorResponse::decode(&body).map(|refusal| refusal.error.code)
    });
    if code.as_deref() == Some(SUBJECT_IDENTITY_UNRESOLVED) {
        return Ok(None);
    }
    warn!(code = ?code, "admin console answered the subject identity lookup with an unknown 404");
    Err(GatewayError::AdminConsoleUnavailable)
}

async fn audit_refusal(response: reqwest::Response) -> Result<()> {
    let body = response.bytes().await.unwrap_or_default();
    if crate::console_refusal::is_licence_refusal_body(&body) {
        tracing::debug!(
            "admin-console refused the audit event because the audit trail is not licensed"
        );
        return Ok(());
    }
    warn!("admin-console refused the audit event without a licence refusal");
    Err(GatewayError::AdminConsoleUnavailable)
}

impl HttpAdminClient {
    pub(super) async fn allowed_models_http(&self, auth: &AuthContext) -> Result<Vec<ModelInfo>> {
        Ok(self
            .user_models_http(auth)
            .await?
            .into_iter()
            .map(UserModel::into_model_info)
            .collect())
    }

    pub(super) async fn model_input_support_http(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<ModelInputSupport> {
        let models = self.user_models_http(auth).await?;
        Ok(ModelInputSupport::for_selected(&models, selected))
    }

    pub(super) async fn model_options_http(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<ModelOptions> {
        let models = self.user_models_http(auth).await?;
        Ok(ModelOptions::for_selected(&models, selected))
    }

    pub(super) async fn model_reasoning_http(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<Option<bool>> {
        let models = self.user_models_http(auth).await?;
        Ok(ModelReasoning::for_selected(&models, selected))
    }

    async fn user_models_http(&self, auth: &AuthContext) -> Result<Vec<UserModel>> {
        let url = self.console_url(auth.tenant(), &format!("/users/{}/models", auth.user()))?;
        let request = match auth.allowed_model_ids() {
            [] => self.http.get(&url),
            allowed => self
                .http
                .get(&url)
                .query(&[("allowedModelIds", allowed.join(","))]),
        };
        let response = self
            .apply_scope_headers(request, auth)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "admin-console models fetch failed");
                GatewayError::AdminConsoleUnavailable
            })?;

        if !response.status().is_success() {
            warn!(status = %response.status(), "admin-console models non-success");
            return Err(GatewayError::AdminConsoleUnavailable);
        }

        response
            .json::<DataEnvelope<Vec<UserModel>>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("models parse: {e}")))
    }

    pub(super) async fn validate_integration_key_http(
        &self,
        token_hash: &str,
    ) -> Result<ValidatedIntegrationKey> {
        let url = format!(
            "{}/internal/v1/gateway/integration-access-keys/validations",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .json(&TokenHashRequest { token_hash })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        integration_key_validation_status(response.status(), response.headers())?;

        let DataEnvelope { data } = response
            .json::<DataEnvelope<IntegrationKeyValidation>>()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;

        if !integration_model_refs_are_header_safe(&data.allowed_model_ids) {
            return Err(GatewayError::Unauthenticated);
        }

        Ok(ValidatedIntegrationKey {
            key_id: data.key_id,
            tenant_id: data.tenant_id,
            acting_user_id: data.acting_user_id,
            agent_registration_id: data.agent_registration_id,
            role_ids: data.role_ids.into(),
            label: data.label,
            allowed_model_ids: data.allowed_model_ids.into(),
            rate_limit_rpm: data.rate_limit_rpm,
            ip_allowlist: data.ip_allowlist.into(),
            mcp_server_names: data.mcp_server_names.into(),
            allow_client_declared_tools: data.allow_client_declared_tools,
            client_execution_rules: data.client_execution_rules,
            plant_canary_tokens: data.plant_canary_tokens,
        })
    }

    pub(super) async fn integration_rotation_due_http(
        &self,
        token_hash: &str,
    ) -> Result<IntegrationRotationDue> {
        let url = format!(
            "{}/internal/v1/gateway/integration-access-key-rotation-checks",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .json(&TokenHashRequest { token_hash })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        integration_key_status(response.status())?;
        response
            .json::<DataEnvelope<IntegrationRotationDue>>()
            .await
            .map(|wire| wire.data)
            .map_err(|_| GatewayError::AdminConsoleUnavailable)
    }

    pub(super) async fn rotate_integration_key_self_http(
        &self,
        token_hash: &str,
        overlap_seconds: u32,
        idempotency_key: &str,
    ) -> Result<IntegrationRotationResult> {
        let url = format!(
            "{}/internal/v1/gateway/integration-access-key-rotations",
            self.base_url
        );
        let body = SelfRotateRequest {
            token_hash,
            overlap_seconds,
        };
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, idempotency_key)
            .json(&body)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        self_rotation_status(response.status(), response.headers())?;
        response
            .json::<DataEnvelope<IntegrationRotationResult>>()
            .await
            .map(|wire| wire.data)
            .map_err(|_| GatewayError::AdminConsoleUnavailable)
    }

    pub(super) async fn fetch_credential_http(
        &self,
        tenant: TenantId,
        provider_id: &str,
        model_id: Option<&str>,
    ) -> Result<Credential> {
        let url = self.console_url(tenant, &format!("/providers/{}/credential", provider_id))?;
        let request = match model_id {
            Some(id) => self.http.get(&url).query(&[("modelId", id)]),
            None => self.http.get(&url),
        };
        let response = crate::request_correlation::house(request)
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, provider = provider_id, "tenant credential request failed");
                GatewayError::AdminConsoleUnavailable
            })?;

        if !response.status().is_success() {
            if response.status() == reqwest::StatusCode::NOT_FOUND {
                return Err(GatewayError::Forbidden(
                    crate::error::ForbiddenReason::CredentialRequired,
                ));
            }
            warn!(
                status = %response.status(),
                provider = provider_id,
                "tenant credential non-404 error"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data: body } = response
            .json::<DataEnvelope<ProviderCredential>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("cred parse: {e}")))?;
        let mut cred = Credential::new(SecretString::from(body.api_key));
        if provider_id == "ollama" {
            cred.ollama = crate::providers::OllamaConnection {
                transport: body.ollama_transport,
                context_tokens: body.ollama_context_tokens,
                ca_pem: body.ollama_ca_pem,
            };
        }
        if let Some(url) = body.base_url {
            cred = cred.with_base_url(url);
        }
        if let Some(version) = body.api_version.filter(|v| !v.trim().is_empty()) {
            cred = cred.with_api_version(version);
        }
        Ok(cred)
    }

    pub(super) async fn post_audit_http(&self, event: AuditEvent) -> Result<()> {
        let url = format!("{}/internal/v1/gateway/audit-events", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.request_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                tracing::error!(error = %e, "audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if response.status() == reqwest::StatusCode::FORBIDDEN {
            return audit_refusal(response).await;
        }
        if !ingest_accepted(response.status()) {
            warn!(status = %response.status(), "audit post rejected by admin-console");
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_session_crypto_audit_http(
        &self,
        event: SessionCryptoAuditEvent,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/session-crypto-audit-events",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "session crypto audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "session crypto audit post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "session-crypto-audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_audit_dropped_http(&self, event: AuditDroppedEvent) -> Result<()> {
        let url = format!(
            "{}{}",
            self.base_url,
            crate::audit_outbox::AuditKind::AuditDropped.console_path()
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.request_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "audit drop summary post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "audit drop summary post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "audit-dropped-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_tool_approval_audit_http(
        &self,
        event: ToolApprovalAuditEvent,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/tool-approval-audit-events",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.approval_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "tool approval audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "tool approval audit post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "tool-approval-audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_session_retention_audit_http(
        &self,
        event: SessionRetentionAuditEvent,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/session-retention-audit-events",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.request_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "session retention audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(GatewayError::NotFound);
        }
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "session retention audit post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "session-retention-audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_session_delete_audit_http(
        &self,
        event: SessionDeleteAuditEvent,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/session-delete-audit-events",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.request_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "session delete audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "session delete audit post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "session-delete-audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn post_session_download_audit_http(
        &self,
        event: SessionDownloadAuditEvent,
    ) -> Result<()> {
        let url = format!(
            "{}/internal/v1/gateway/session-download-audit-events",
            self.base_url
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, event.request_id.to_string())
            .json(&event)
            .send()
            .await
            .map_err(|e| {
                warn!(error = %e, "session download audit post failed");
                GatewayError::AdminConsoleUnavailable
            })?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = %response.status(),
                "session download audit post rejected by admin-console"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "session-download-audit-events")
            .await
            .map(|_| ())
    }

    pub(super) async fn license_status_http(&self, tenant: TenantId) -> Result<LicenseStatus> {
        let url = self.console_url(tenant, "/license")?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let status = response
            .json::<DataEnvelope<LicenseStatus>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("license parse: {e}")))?;
        crate::routes::chat::request_log::licence_observed(&status);
        Ok(status)
    }

    pub(super) async fn user_status_http(
        &self,
        tenant: TenantId,
        user: UserId,
    ) -> Result<UserStatus> {
        let url = self.console_url(tenant, &format!("/users/{}/status", user))?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<UserStatus>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("user status parse: {e}")))
    }

    pub(super) async fn resolve_subject_identity_http(
        &self,
        tenant: TenantId,
        external_subject_id: &str,
    ) -> Result<Option<uuid::Uuid>> {
        let url = self.console_url(tenant, "/subject-identity/resolutions")?;
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .json(&SubjectIdentityRequest {
                external_subject_id,
            })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return unresolved_subject(response).await;
        }
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        let DataEnvelope { data: body } = response
            .json::<DataEnvelope<SubjectIdentityMatch>>()
            .await
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("subject identity parse: {e}")))?;
        Ok(Some(body.subject_id))
    }

    pub(super) async fn resolve_principal_http(
        &self,
        request: &PrincipalResolveRequest,
    ) -> Result<ResolvedPrincipal> {
        let url = format!(
            "{}/internal/v1/gateway/principals/resolutions",
            self.base_url,
        );
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .json(request)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;

        match response.status() {
            status if status.is_success() => response
                .json::<DataEnvelope<ResolvedPrincipal>>()
                .await
                .map(|wire| wire.data)
                .map_err(|e| {
                    GatewayError::Internal(anyhow::anyhow!("principal resolve parse: {e}"))
                }),
            reqwest::StatusCode::FORBIDDEN => Err(principal_refusal(response).await),
            reqwest::StatusCode::NOT_FOUND => {
                warn!("admin console does not know this subject and did not provision it");
                Err(GatewayError::Unauthenticated)
            }
            reqwest::StatusCode::CONFLICT => {
                warn!(
                    "admin console could not provision this subject: it collides with an existing \
                     user record. An administrator must reconcile the duplicate before this user \
                     can authenticate"
                );
                Err(GatewayError::Unauthenticated)
            }
            reqwest::StatusCode::BAD_REQUEST => {
                warn!("admin console rejected the principal resolve request as malformed");
                Err(GatewayError::Unauthenticated)
            }
            _ => Err(GatewayError::AdminConsoleUnavailable),
        }
    }

    pub(super) async fn persona_http(
        &self,
        tenant: TenantId,
        persona_id: uuid::Uuid,
    ) -> Result<PersonaInfo> {
        let url = self.console_url(tenant, &format!("/personas/{}", persona_id))?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(GatewayError::NotFound);
        }
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<_>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("persona parse: {e}")))
    }

    pub(super) async fn persona_by_name_http(
        &self,
        tenant: TenantId,
        name: &str,
    ) -> Result<PersonaInfo> {
        let url = self.console_url(
            tenant,
            &format!("/personas?name={}", urlencoding::encode(name)),
        )?;
        let personas = self.personas_http(&url).await?;
        let mut matching = personas.into_iter().filter(|persona| persona.name == name);
        let found = matching.next().ok_or(GatewayError::NotFound)?;
        if matching.next().is_some() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(found)
    }

    pub(super) async fn personas_http(&self, url: &str) -> Result<Vec<PersonaInfo>> {
        let response = crate::request_correlation::house(self.http.get(url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<Vec<PersonaInfo>>>(response, "personas")
            .await
            .map(|wire| wire.data)
    }

    pub(super) async fn default_persona_http(
        &self,
        tenant: TenantId,
        app: PersonaApp,
    ) -> Result<PersonaInfo> {
        let url = self.console_url(tenant, &format!("/default-persona?app={}", app.as_query()))?;
        let response = crate::request_correlation::house(self.http.get(&url))
            .header("authorization", self.bearer())
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(GatewayError::Forbidden(
                crate::error::ForbiddenReason::Persona,
            ));
        }
        if !response.status().is_success() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        response
            .json::<DataEnvelope<_>>()
            .await
            .map(|wire| wire.data)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("default persona parse: {e}")))
    }

    pub(super) async fn evaluate_policy_http(
        &self,
        auth: &AuthContext,
        prompt: &str,
    ) -> Result<PolicyDecision> {
        let url = self.console_url(auth.tenant(), "/policy-evaluations")?;
        policy_prompt_within_limit(prompt)?;
        let response = self
            .apply_scope_headers(self.http.post(&url), auth)
            .json(&PolicyEvaluateRequest { prompt })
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
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("policy parse: {e}")))
    }
}

#[cfg(test)]
#[path = "admin_client_1_tests.rs"]
mod principal_refusal_tests;
