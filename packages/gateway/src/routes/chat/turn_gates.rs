use super::*;

pub(super) fn user_status_verdict(status: &crate::admin::UserStatus) -> Result<()> {
    if !status.tenant_enabled {
        return Err(GatewayError::Forbidden(ForbiddenReason::TenantDisabled));
    }
    if !status.enabled {
        return Err(GatewayError::Forbidden(ForbiddenReason::UserDisabled));
    }
    if status.suspended {
        return Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended));
    }
    Ok(())
}

pub(super) fn license_verdict(license: &crate::admin::LicenseStatus) -> Result<()> {
    if !license.is_usable() {
        return Err(GatewayError::Forbidden(ForbiddenReason::License));
    }
    if crate::entitlement::enforce(license.entitlement_token.as_ref()).is_err() {
        return Err(GatewayError::Forbidden(ForbiddenReason::License));
    }
    Ok(())
}

pub(crate) async fn enforce_active(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthedUser,
) -> Result<()> {
    let status = admin.user_status(authed.tenant(), authed.user()).await?;
    user_status_verdict(&status)
}

pub(crate) async fn enforce_license(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthedUser,
) -> Result<()> {
    let license = admin.license_status(authed.tenant()).await?;
    license_verdict(&license)
}

pub(crate) async fn enforce_active_cached(
    admin: &Arc<dyn AdminClient>,
    rate_limiter: &RateLimiter,
    authed: &AuthedUser,
    ttl_secs: u64,
) -> Result<()> {
    if ttl_secs == 0 {
        return enforce_active(admin, authed).await;
    }
    let key = format!("ibgw:enf:user:t:{}:u:{}", authed.tenant(), authed.user());
    if let Some(status) = rate_limiter
        .get_json::<crate::admin::UserStatus>(&key)
        .await
    {
        return user_status_verdict(&status);
    }
    let status = admin.user_status(authed.tenant(), authed.user()).await?;
    rate_limiter.set_json(&key, &status, ttl_secs as i64).await;
    user_status_verdict(&status)
}

pub(super) fn license_cache_key(tenant: gateway_core::ids::TenantId) -> String {
    format!("ibgw:enf:lic:t:{tenant}")
}

pub(crate) async fn resolve_content_scanner(
    admin: &Arc<dyn AdminClient>,
    rate_limiter: &RateLimiter,
    authed: &AuthContext,
) -> Result<Option<Arc<dyn crate::content_dlp::ContentScanner>>> {
    let license = license_status_cached(admin, rate_limiter, authed.tenant()).await?;
    let entitled = crate::entitlement::token_grants_feature(
        license.entitlement_token.as_ref(),
        "dataProtection",
    ) || crate::entitlement::token_grants_feature(
        license.entitlement_token.as_ref(),
        "basicSecretScanning",
    );
    Ok(entitled_content_scanner(
        crate::extensions::current(),
        entitled,
        admin.clone(),
    ))
}

pub(crate) fn entitled_content_scanner(
    extensions: &crate::extensions::Extensions,
    entitled: bool,
    admin: Arc<dyn AdminClient>,
) -> Option<Arc<dyn crate::content_dlp::ContentScanner>> {
    if !entitled {
        return None;
    }
    crate::content_dlp::scanner_from(extensions, admin)
}

pub(crate) async fn license_status_cached(
    admin: &Arc<dyn AdminClient>,
    rate_limiter: &RateLimiter,
    tenant: gateway_core::ids::TenantId,
) -> Result<crate::admin::LicenseStatus> {
    if let Some(license) = rate_limiter
        .get_json::<crate::admin::LicenseStatus>(&license_cache_key(tenant))
        .await
    {
        return Ok(license);
    }
    admin.license_status(tenant).await
}

pub(crate) async fn enforce_license_cached(
    admin: &Arc<dyn AdminClient>,
    rate_limiter: &RateLimiter,
    authed: &AuthedUser,
    ttl_secs: u64,
) -> Result<()> {
    if ttl_secs == 0 {
        return enforce_license(admin, authed).await;
    }
    let key = license_cache_key(authed.tenant());
    if let Some(license) = rate_limiter
        .get_json::<crate::admin::LicenseStatus>(&key)
        .await
    {
        return license_verdict(&license);
    }
    let license = admin.license_status(authed.tenant()).await?;
    rate_limiter.set_json(&key, &license, ttl_secs as i64).await;
    license_verdict(&license)
}

pub(crate) fn observability_from_license(license: &crate::admin::LicenseStatus) -> bool {
    crate::extensions::current().is_enterprise()
        && crate::entitlement::token_grants_module(
            license.entitlement_token.as_ref(),
            "observability",
        )
}

pub(crate) fn chat_audit_enabled<E>(
    license: &std::result::Result<crate::admin::LicenseStatus, E>,
) -> bool {
    match license {
        Ok(license) => license.chat_audit_licensed(),
        Err(_) => true,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AuditGate {
    pub chat_audit: bool,
    pub record_metrics: bool,
}

impl AuditGate {
    pub(crate) fn from_license<E>(
        license: &std::result::Result<crate::admin::LicenseStatus, E>,
    ) -> Self {
        let record_metrics = match license {
            Ok(license) => observability_from_license(license),
            Err(_) => false,
        };
        Self {
            chat_audit: chat_audit_enabled(license),
            record_metrics,
        }
    }

    pub(crate) fn should_post(self) -> bool {
        self.chat_audit || self.record_metrics
    }
}

pub(crate) async fn audit_gate(admin: &dyn AdminClient, authed: &AuthContext) -> AuditGate {
    AuditGate::from_license(&admin.license_status(authed.tenant()).await)
}

pub(crate) struct DeniedTurn<'a> {
    pub(crate) session_id: Option<Uuid>,
    pub(crate) request_id: Uuid,
    pub(crate) model_id: &'a str,
    pub(crate) provider_id: &'a str,
    pub(crate) outcome: AuditOutcome,
}

pub(crate) async fn audit_deny(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    denied: DeniedTurn<'_>,
    caller: &CallerMeta,
    start: Instant,
    wire_user_hash: Option<String>,
) {
    let DeniedTurn {
        session_id,
        request_id,
        model_id,
        provider_id,
        outcome,
    } = denied;
    let (integration_key_id, auth_method) = audit_auth_extras(authed);
    let event = AuditEvent {
        user_id: authed.user(),
        request_id,
        model_id: recorded_labels::recorded_model_label(model_id),
        provider_id: recorded_labels::recorded_provider_label(provider_id),
        prompt_tokens: 0,
        completion_tokens: 0,
        outcome,
        duration_ms: start.elapsed().as_millis() as u64,
        actor_email: (!authed.is_integration())
            .then(|| authed.actor_email().map(str::to_string))
            .flatten(),
        ip_address: (!authed.is_integration())
            .then(|| caller.ip.clone())
            .flatten(),
        user_agent: (!authed.is_integration())
            .then(|| caller.user_agent.clone())
            .flatten(),
        attachment_count: 0,
        attachment_bytes: 0,
        integration_key_id,
        auth_method,
        wire_user_hash: (!authed.is_integration())
            .then_some(wire_user_hash)
            .flatten(),
        session_id: session_id.map(|id| id.to_string()),
        llm_tool_call_count: 0,
        record_metrics: false,
    };
    let admin = admin.clone();
    let authed = authed.clone();
    crate::lifecycle::spawn_tracked(async move {
        let gate = audit_gate(admin.as_ref(), &authed).await;
        if !gate.should_post() {
            return;
        }
        let event = AuditEvent {
            record_metrics: gate.record_metrics,
            ..event
        };
        if let Err(e) = admin.post_audit(event).await {
            warn!(error = %e, "deny audit post failed");
        }
    });
}
