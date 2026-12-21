use serde::Deserialize;

pub(crate) const FAILOVER_SURFACE_CHAT_NONSTREAM: &str = "chat_completions_nonstream";
pub(crate) const FAILOVER_SURFACE_RESPONSES_NONSTREAM: &str = "responses_nonstream";
#[cfg(test)]
pub(crate) const FAILOVER_SURFACE: &str = FAILOVER_SURFACE_CHAT_NONSTREAM;
pub(crate) const FAILOVER_MAX_ATTEMPTS_CAP: u32 = 3;
pub(crate) const FAILOVER_MAX_ATTEMPTS_DEFAULT: u32 = 2;

fn is_allowed_failover_surface(surface: &str) -> bool {
    surface == FAILOVER_SURFACE_CHAT_NONSTREAM || surface == FAILOVER_SURFACE_RESPONSES_NONSTREAM
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailoverRouteTarget {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailoverMatch {
    pub requested_model_id: Option<String>,
    pub requested_model_family: Option<String>,
    pub requested_provider_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FailoverConfig {
    pub enabled: bool,
    pub tenant_id: String,
    pub surface: String,
    #[serde(rename = "match")]
    pub match_: FailoverMatch,
    pub primary: FailoverRouteTarget,
    pub fallbacks: Vec<FailoverRouteTarget>,
    pub failover_on: Vec<String>,
    #[serde(default = "default_max_attempts")]
    pub max_attempts: u32,
    #[serde(default = "default_true")]
    pub same_model_only: bool,
    #[serde(default)]
    pub cross_model_allowed: bool,
    #[serde(default)]
    pub provider429_failover: bool,
    pub policy_id: String,
}

fn default_max_attempts() -> u32 {
    FAILOVER_MAX_ATTEMPTS_DEFAULT
}

fn default_true() -> bool {
    true
}

impl FailoverConfig {
    pub(crate) fn from_json_str(raw: &str) -> Result<Self, String> {
        let parsed: Self =
            serde_json::from_str(raw).map_err(|e| format!("invalid failover config json: {e}"))?;
        parsed.validate()
    }

    fn validate(self) -> Result<Self, String> {
        if !is_allowed_failover_surface(&self.surface) {
            return Err("unsupported failover surface".into());
        }
        if self.same_model_only && self.cross_model_allowed {
            return Err("sameModelOnly and crossModelAllowed cannot both be true".into());
        }
        if self.max_attempts < 1 || self.max_attempts > FAILOVER_MAX_ATTEMPTS_CAP {
            return Err("maxAttempts out of bounds".into());
        }
        if self.enabled && self.fallbacks.is_empty() {
            return Err("enabled failover config requires fallbacks".into());
        }
        if self.failover_on.is_empty() {
            return Err("failoverOn required".into());
        }
        if self.match_.requested_model_id.is_none()
            && self.match_.requested_model_family.is_none()
            && self.match_.requested_provider_id.is_none()
        {
            return Err("match requires at least one field".into());
        }
        if self.policy_id.is_empty()
            || self.policy_id.to_lowercase().contains("sk-")
            || self.policy_id.contains("igk_")
        {
            return Err("policyId unsafe or empty".into());
        }
        if self.failover_on.iter().any(|c| c == "provider_429") && !self.provider429_failover {
            return Err("provider_429 requires provider429Failover".into());
        }
        for never in NEVER_FAILOVER_CLASSES {
            if self.failover_on.iter().any(|c| c == never) {
                return Err(format!("never-failover class in failoverOn: {never}"));
            }
        }
        for fb in &self.fallbacks {
            if routes_equal(fb, &self.primary) {
                return Err("fallback must not equal primary".into());
            }
            let cross = fb.model_id != self.primary.model_id;
            if cross && !self.cross_model_allowed {
                return Err("cross-model fallback requires crossModelAllowed".into());
            }
            if cross && self.same_model_only {
                return Err("cross-model fallback blocked by sameModelOnly".into());
            }
        }
        Ok(self)
    }
}

const NEVER_FAILOVER_CLASSES: &[&str] = &[
    "invalid_request",
    "auth_failure",
    "tenant_denied",
    "integration_key_denied",
    "model_not_allowed",
    "provider_not_allowed",
    "budget_exceeded",
    "ellmgate_rate_limited",
    "policy_denied",
    "safety_denied",
    "malformed_payload",
    "unsupported_feature",
    "provider_bad_request",
];

const ELIGIBLE_CLASSES: &[&str] = &[
    "provider_timeout",
    "provider_network",
    "provider_unavailable",
    "provider_5xx",
    "provider_429",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FallbackPolicyCheck {
    Allowed,
    Denied(&'static str),
    Ambiguous,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FailoverDecisionInput<'a> {
    pub config: &'a FailoverConfig,
    pub surface: &'a str,
    pub requested_provider_id: &'a str,
    pub requested_model_id: &'a str,
    pub requested_model_family: Option<&'a str>,
    pub primary: &'a FailoverRouteTarget,
    pub ordered_fallbacks: &'a [FailoverRouteTarget],
    pub attempt_number: u32,
    pub last_failure_class: &'a str,
    pub failure_code: Option<&'a str>,
    pub failed_route: &'a FailoverRouteTarget,
    pub fallback_candidate: Option<&'a FailoverRouteTarget>,
    pub fallback_policy_check: FallbackPolicyCheck,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FailoverNextAttempt {
    pub provider_id: String,
    pub model_id: String,
    pub attempt_number: u32,
    pub route_policy_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FailoverDecision {
    pub allow: bool,
    pub reason_code: &'static str,
    pub next_attempt: Option<FailoverNextAttempt>,
}

fn routes_equal(a: &FailoverRouteTarget, b: &FailoverRouteTarget) -> bool {
    a.provider_id == b.provider_id && a.model_id == b.model_id
}

fn is_never(class: &str) -> bool {
    NEVER_FAILOVER_CLASSES.contains(&class)
}

fn is_eligible_name(class: &str) -> bool {
    ELIGIBLE_CLASSES.contains(&class)
}

pub(crate) fn evaluate_failover_route_policy(input: FailoverDecisionInput<'_>) -> FailoverDecision {
    let deny = |reason_code: &'static str| FailoverDecision {
        allow: false,
        reason_code,
        next_attempt: None,
    };

    if !input.config.enabled {
        return deny("policy_disabled");
    }
    if input.surface == "chat_completions_stream" || input.surface == "responses_stream" {
        return deny("streaming_surface_not_supported");
    }
    if !is_allowed_failover_surface(input.surface)
        || !is_allowed_failover_surface(input.config.surface.as_str())
        || input.surface != input.config.surface
    {
        return deny("unsupported_surface");
    }
    if input.config.same_model_only && input.config.cross_model_allowed {
        return deny("invalid_or_missing_policy");
    }
    if !routes_equal(input.primary, &input.config.primary) {
        return deny("unsafe_input");
    }
    if input.ordered_fallbacks.len() != input.config.fallbacks.len() {
        return deny("unsafe_input");
    }
    for (idx, fb) in input.ordered_fallbacks.iter().enumerate() {
        if !routes_equal(fb, &input.config.fallbacks[idx]) {
            return deny("unsafe_input");
        }
    }

    let m = &input.config.match_;
    if let Some(ref pid) = m.requested_provider_id
        && pid != input.requested_provider_id
    {
        return deny("route_not_matched");
    }
    if let Some(ref mid) = m.requested_model_id
        && mid != input.requested_model_id
    {
        return deny("route_not_matched");
    }
    if let Some(ref family) = m.requested_model_family {
        match input.requested_model_family {
            Some(f) if f == family.as_str() => {}
            _ => return deny("route_not_matched"),
        }
    }

    if input.attempt_number < 1 {
        return deny("unsafe_input");
    }
    if input.attempt_number >= input.config.max_attempts {
        return deny("max_attempts_reached");
    }

    let class = input.last_failure_class;
    if is_never(class) {
        return deny("failure_never_failover");
    }
    if !is_eligible_name(class) {
        return deny("unknown_failure_class");
    }
    if class == "provider_429" && !input.config.provider429_failover {
        return deny("provider429_not_opted_in");
    }
    if !input.config.failover_on.iter().any(|c| c == class) {
        return deny("failure_not_eligible");
    }

    let Some(candidate) = input.fallback_candidate else {
        return deny("fallback_missing");
    };
    if !input
        .config
        .fallbacks
        .iter()
        .any(|fb| routes_equal(fb, candidate))
    {
        return deny("fallback_not_in_chain");
    }
    if routes_equal(candidate, input.failed_route) {
        return deny("fallback_equals_failed_route");
    }
    if routes_equal(candidate, &input.config.primary) {
        return deny("fallback_equals_primary_route");
    }

    let cross = candidate.model_id != input.config.primary.model_id;
    if cross && input.config.same_model_only {
        return deny("same_model_required");
    }
    if cross && !input.config.cross_model_allowed {
        return deny("cross_model_not_allowed");
    }

    match input.fallback_policy_check {
        FallbackPolicyCheck::Ambiguous => return deny("fallback_policy_ambiguous"),
        FallbackPolicyCheck::Denied(code) => {
            return deny(match code {
                "provider_not_allowed"
                | "model_not_allowed"
                | "budget_denied"
                | "rate_limited"
                | "integration_key_denied"
                | "capability_incompatible" => code,
                _ => "fallback_policy_denied",
            });
        }
        FallbackPolicyCheck::Allowed => {}
    }

    let next = input.attempt_number.saturating_add(1);
    if next > input.config.max_attempts || next > FAILOVER_MAX_ATTEMPTS_CAP {
        return deny("max_attempts_reached");
    }

    FailoverDecision {
        allow: true,
        reason_code: "allowed",
        next_attempt: Some(FailoverNextAttempt {
            provider_id: candidate.provider_id.clone(),
            model_id: candidate.model_id.clone(),
            attempt_number: next,
            route_policy_id: input.config.policy_id.clone(),
        }),
    }
}

pub(crate) fn failover_runtime_enabled_from(raw: Option<&str>) -> bool {
    match raw {
        Some(value) => {
            let trimmed = value.trim();
            trimmed.eq_ignore_ascii_case("true")
                || trimmed == "1"
                || trimmed.eq_ignore_ascii_case("on")
        }
        None => false,
    }
}

pub(crate) fn load_failover_config_from_env() -> Option<FailoverConfig> {
    if !failover_runtime_enabled_from(std::env::var("GATEWAY_FAILOVER_ENABLED").ok().as_deref()) {
        return None;
    }
    let raw = std::env::var("GATEWAY_FAILOVER_CONFIG_JSON").ok()?;
    FailoverConfig::from_json_str(&raw).ok()
}

pub(crate) fn classify_gateway_error_for_failover(
    err: &crate::error::GatewayError,
) -> &'static str {
    use crate::error::{ForbiddenReason, GatewayError};
    match err {
        GatewayError::RateLimited | GatewayError::ProviderRateLimited(_) => "provider_429",
        GatewayError::ProviderRejected => "auth_failure",
        GatewayError::BadRequest(_) => "provider_bad_request",
        GatewayError::Refused(refusal)
            if refusal.code()
                == gateway_core::service_refusal::PROVIDER_REQUEST_REJECTED.code() =>
        {
            "provider_bad_request"
        }
        GatewayError::Refused(refusal)
            if refusal.code() == gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED.code() =>
        {
            "provider_unavailable"
        }
        GatewayError::Forbidden(ForbiddenReason::Quota(_)) => "budget_exceeded",
        GatewayError::Forbidden(ForbiddenReason::ContentPolicy) => "policy_denied",
        GatewayError::Forbidden(
            ForbiddenReason::UserDisabled | ForbiddenReason::TenantDisabled,
        ) => "tenant_denied",
        GatewayError::Unauthenticated | GatewayError::TokenRejected(_) => "auth_failure",
        GatewayError::NotSupported => "unsupported_feature",
        GatewayError::AdminConsoleUnavailable
        | GatewayError::ServiceUnavailable
        | GatewayError::ProviderUnavailable
        | GatewayError::ProviderTimeout => "provider_unavailable",
        GatewayError::Internal(_) => "provider_5xx",
        _ => "unknown",
    }
}

pub(crate) fn classify_buffered_provider_error() -> &'static str {
    "provider_unavailable"
}

pub(crate) fn primary_attempt_failed(
    buffered: &crate::error::Result<super::BufferedChatOutcome>,
) -> bool {
    use crate::admin::AuditOutcome;
    match buffered {
        Ok(outcome)
            if outcome.error_detail.as_deref()
                == Some(super::streaming::ACCOUNTING_FAILURE_MESSAGE)
                || outcome.refusal_class.as_deref()
                    == Some(gateway_core::error::TOOL_NOT_ALLOWED_CODE) =>
        {
            false
        }
        Err(crate::error::GatewayError::Forbidden(
            crate::error::ForbiddenReason::ToolNotAllowed,
        )) => false,
        Err(_) => true,
        Ok(outcome) if outcome.errored => true,
        Ok(outcome)
            if matches!(
                outcome.outcome,
                AuditOutcome::Error | AuditOutcome::Cancelled
            ) =>
        {
            true
        }
        Ok(_) => false,
    }
}

pub(crate) fn classify_primary_failure(
    buffered: &crate::error::Result<super::BufferedChatOutcome>,
) -> &'static str {
    use crate::admin::AuditOutcome;
    match buffered {
        Err(err) => classify_gateway_error_for_failover(err),
        Ok(outcome) if outcome.errored => classify_buffered_provider_error(),
        Ok(outcome) if matches!(outcome.outcome, AuditOutcome::Error) => {
            classify_buffered_provider_error()
        }
        Ok(outcome) if matches!(outcome.outcome, AuditOutcome::Cancelled) => "unknown",
        Ok(_) => "unknown",
    }
}

pub(crate) async fn recheck_fallback_policy(
    admin: &dyn crate::admin::AdminClient,
    providers: &crate::providers::ProviderRegistry,
    rate_limiter: &crate::ratelimit::RateLimiter,
    authed: &crate::auth_context::AuthContext,
    candidate: &FailoverRouteTarget,
) -> (FallbackPolicyCheck, Option<crate::admin::ModelInfo>) {
    if providers.get(&candidate.provider_id).is_none() {
        return (FallbackPolicyCheck::Denied("provider_not_allowed"), None);
    }

    let allowed = match admin.allowed_models(authed).await {
        Ok(models) => models,
        Err(_) => return (FallbackPolicyCheck::Ambiguous, None),
    };

    let Some(selected) = super::resolve_model(
        &allowed,
        &candidate.model_id,
        Some(candidate.provider_id.as_str()),
    ) else {
        return (FallbackPolicyCheck::Denied("model_not_allowed"), None);
    };

    match admin.check_quota(authed, &selected.model_id).await {
        Ok(quota) if !quota.allowed => {
            return (FallbackPolicyCheck::Denied("budget_denied"), None);
        }
        Ok(_) => {}
        Err(_) => return (FallbackPolicyCheck::Ambiguous, None),
    }

    match rate_limiter
        .check_chat(authed.tenant(), authed.user())
        .await
    {
        Ok(()) => {}
        Err(crate::error::GatewayError::RateLimited) => {
            return (FallbackPolicyCheck::Denied("rate_limited"), None);
        }
        Err(_) => return (FallbackPolicyCheck::Ambiguous, None),
    }

    (FallbackPolicyCheck::Allowed, Some(selected))
}

pub(crate) async fn decide_openai_nonstream_failover(
    config: Option<&FailoverConfig>,
    authed: &crate::auth_context::AuthContext,
    primary_selected: &crate::admin::ModelInfo,
    failure_class: &str,
    admin: &dyn crate::admin::AdminClient,
    providers: &crate::providers::ProviderRegistry,
    rate_limiter: &crate::ratelimit::RateLimiter,
) -> Option<(FailoverNextAttempt, crate::admin::ModelInfo)> {
    decide_openai_nonstream_failover_for_surface(
        config,
        FAILOVER_SURFACE_CHAT_NONSTREAM,
        authed,
        primary_selected,
        failure_class,
        FailoverDeps {
            admin,
            providers,
            rate_limiter,
        },
    )
    .await
}

#[derive(Clone, Copy)]
pub(crate) struct FailoverDeps<'a> {
    pub(crate) admin: &'a dyn crate::admin::AdminClient,
    pub(crate) providers: &'a crate::providers::ProviderRegistry,
    pub(crate) rate_limiter: &'a crate::ratelimit::RateLimiter,
}

pub(crate) async fn decide_openai_nonstream_failover_for_surface(
    config: Option<&FailoverConfig>,
    surface: &str,
    authed: &crate::auth_context::AuthContext,
    primary_selected: &crate::admin::ModelInfo,
    failure_class: &str,
    deps: FailoverDeps<'_>,
) -> Option<(FailoverNextAttempt, crate::admin::ModelInfo)> {
    let FailoverDeps {
        admin,
        providers,
        rate_limiter,
    } = deps;
    let config = config?;
    if !config.enabled {
        return None;
    }
    if !is_allowed_failover_surface(surface) || config.surface != surface {
        return None;
    }
    if config.tenant_id != authed.tenant().to_string() {
        return None;
    }

    let primary = FailoverRouteTarget {
        provider_id: primary_selected.provider_id.clone(),
        model_id: primary_selected.model_id.clone(),
    };
    if !routes_equal(&primary, &config.primary) {
        return None;
    }

    let candidate = config.fallbacks.first()?;
    let (policy_check, resolved) =
        recheck_fallback_policy(admin, providers, rate_limiter, authed, candidate).await;

    let mut effective_policy = policy_check;
    if let Some(fallback_selected) = resolved.as_ref()
        && let Some(cap_surface) =
            super::provider_capability::failover_surface_from_config_surface(surface)
        && !super::provider_capability::enforce_failover_capability_compatibility(
            providers,
            primary_selected,
            fallback_selected,
            cap_surface,
        )
    {
        effective_policy = FallbackPolicyCheck::Denied("capability_incompatible");
    }

    let decision = evaluate_failover_route_policy(FailoverDecisionInput {
        config,
        surface,
        requested_provider_id: primary_selected.provider_id.as_str(),
        requested_model_id: primary_selected.model_id.as_str(),
        requested_model_family: None,
        primary: &config.primary,
        ordered_fallbacks: &config.fallbacks,
        attempt_number: 1,
        last_failure_class: failure_class,
        failure_code: None,
        failed_route: &primary,
        fallback_candidate: Some(candidate),
        fallback_policy_check: effective_policy,
    });

    if !decision.allow {
        return None;
    }
    let next = decision.next_attempt?;
    let selected = resolved?;
    Some((next, selected))
}

pub(crate) fn wire_model_label(selected: &crate::admin::ModelInfo) -> String {
    match selected.provider_id.as_str() {
        "" => selected.model_id.clone(),
        _ => format!("{}/{}", selected.provider_id, selected.model_id),
    }
}

#[cfg(test)]
#[path = "failover_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "failover_responses_tests.rs"]
mod responses_tests;
