use super::provider_capability::{
    CapabilityTriState, GatewayCapabilitySurface, ProviderCapabilityView, SurfaceSupportDecision,
    capability_view_for_runtime, decide_surface_support,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UsageExtractionDecision {
    ExplicitProviderMetadata,
    Missing,
    UnknownCapability,
    UnsupportedSurface,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BudgetEnforcementDecision {
    Eligible,
    HardStopped,
    Unsupported,
    UnknownCapability,
}

pub(crate) fn decide_usage_extraction(
    view: &ProviderCapabilityView,
    surface: GatewayCapabilitySurface,
    provider_reported_tokens: Option<(u32, u32)>,
) -> UsageExtractionDecision {
    let surface_decision = decide_surface_support(view, surface);
    match surface_decision {
        SurfaceSupportDecision::Unsupported => UsageExtractionDecision::UnsupportedSurface,
        SurfaceSupportDecision::UnknownCapability => UsageExtractionDecision::UnknownCapability,
        SurfaceSupportDecision::Supported => match view.supports_usage_tokens {
            CapabilityTriState::Unsupported => UsageExtractionDecision::UnsupportedSurface,
            CapabilityTriState::Unknown => UsageExtractionDecision::UnknownCapability,
            CapabilityTriState::Supported => match provider_reported_tokens {
                Some((input, output)) if input > 0 || output > 0 => {
                    UsageExtractionDecision::ExplicitProviderMetadata
                }
                Some(_) | None => UsageExtractionDecision::Missing,
            },
        },
    }
}

#[cfg(test)]
pub(crate) fn decide_token_budget_enforcement(
    view: &ProviderCapabilityView,
    surface: GatewayCapabilitySurface,
    pre_dispatch_token_estimate_available: bool,
) -> BudgetEnforcementDecision {
    if !pre_dispatch_token_estimate_available {
        return BudgetEnforcementDecision::HardStopped;
    }
    match decide_usage_extraction(view, surface, Some((1, 1))) {
        UsageExtractionDecision::ExplicitProviderMetadata => BudgetEnforcementDecision::Eligible,
        UsageExtractionDecision::Missing => BudgetEnforcementDecision::HardStopped,
        UsageExtractionDecision::UnknownCapability => BudgetEnforcementDecision::UnknownCapability,
        UsageExtractionDecision::UnsupportedSurface => BudgetEnforcementDecision::Unsupported,
    }
}

#[cfg(test)]
pub(crate) fn safe_budget_reason_code(decision: BudgetEnforcementDecision) -> &'static str {
    match decision {
        BudgetEnforcementDecision::Eligible => "budget_eligible",
        BudgetEnforcementDecision::HardStopped => "budget_hard_stopped",
        BudgetEnforcementDecision::Unsupported => "budget_unsupported",
        BudgetEnforcementDecision::UnknownCapability => "budget_unknown_capability",
    }
}

#[cfg(test)]
pub(crate) fn exact_cache_runtime_allowed_without_safe_value_policy() -> bool {
    false
}

#[cfg(test)]
pub(crate) fn semantic_cache_runtime_allowed() -> bool {
    false
}

#[cfg(test)]
pub(crate) fn token_budget_runtime_decision() -> BudgetEnforcementDecision {
    BudgetEnforcementDecision::HardStopped
}

#[cfg(test)]
pub(crate) fn cost_budget_runtime_decision() -> BudgetEnforcementDecision {
    BudgetEnforcementDecision::HardStopped
}

pub(crate) fn capability_view_for_usage_extraction(provider_id: &str) -> ProviderCapabilityView {
    capability_view_for_runtime(provider_id, true, true)
}

pub(crate) fn token_fields_for_safe_request_log(
    provider_id: &str,
    surface: super::request_log::RequestLogSurface,
    prompt_tokens: u32,
    completion_tokens: u32,
) -> (Option<u32>, Option<u32>) {
    let view = capability_view_for_usage_extraction(provider_id);
    match decide_usage_extraction(
        &view,
        surface.capability_surface(),
        Some((prompt_tokens, completion_tokens)),
    ) {
        UsageExtractionDecision::ExplicitProviderMetadata => {
            (Some(prompt_tokens), Some(completion_tokens))
        }
        UsageExtractionDecision::Missing
        | UsageExtractionDecision::UnknownCapability
        | UsageExtractionDecision::UnsupportedSurface => (None, None),
    }
}

#[cfg(test)]
use super::provider_capability::ProviderApiFormat;

#[cfg(test)]
pub(crate) fn openai_shaped_usage_capable_view() -> ProviderCapabilityView {
    ProviderCapabilityView {
        api_format: ProviderApiFormat::OpenAiCompatible,
        catalogue_available: true,
        supports_chat: CapabilityTriState::Supported,
        supports_responses: CapabilityTriState::Supported,
        supports_streaming: CapabilityTriState::Supported,
        supports_embeddings: CapabilityTriState::Supported,
        supports_tools: CapabilityTriState::Supported,
        supports_failover: CapabilityTriState::Supported,
        supports_cache_eligibility: CapabilityTriState::Supported,
        supports_usage_tokens: CapabilityTriState::Supported,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_usage_is_not_guessed() {
        let view = openai_shaped_usage_capable_view();
        assert_eq!(
            decide_usage_extraction(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                None
            ),
            UsageExtractionDecision::Missing
        );
        assert_eq!(
            decide_usage_extraction(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                Some((0, 0))
            ),
            UsageExtractionDecision::Missing
        );
    }

    #[test]
    fn unknown_usage_capability_blocks_token_enforcement() {
        let mut view = openai_shaped_usage_capable_view();
        view.supports_usage_tokens = CapabilityTriState::Unknown;
        assert_eq!(
            decide_usage_extraction(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                Some((10, 2))
            ),
            UsageExtractionDecision::UnknownCapability
        );
        assert_eq!(
            decide_token_budget_enforcement(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                true
            ),
            BudgetEnforcementDecision::UnknownCapability
        );
        assert!(
            !safe_budget_reason_code(BudgetEnforcementDecision::UnknownCapability).contains("sk-")
        );
        assert!(
            !safe_budget_reason_code(BudgetEnforcementDecision::UnknownCapability)
                .contains("prompt")
        );
    }

    #[test]
    fn token_enforcement_hard_stops_without_pre_dispatch_estimate() {
        let view = openai_shaped_usage_capable_view();
        assert_eq!(
            decide_token_budget_enforcement(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                false
            ),
            BudgetEnforcementDecision::HardStopped
        );
    }

    #[test]
    fn exact_and_semantic_cache_runtime_remain_blocked() {
        assert!(!exact_cache_runtime_allowed_without_safe_value_policy());
        assert!(!semantic_cache_runtime_allowed());
        assert_eq!(
            token_budget_runtime_decision(),
            BudgetEnforcementDecision::HardStopped
        );
        assert_eq!(
            cost_budget_runtime_decision(),
            BudgetEnforcementDecision::HardStopped
        );
    }

    #[test]
    fn route_wired_token_fields_are_null_when_usage_missing() {
        let (input, output) = token_fields_for_safe_request_log(
            "openai",
            super::super::request_log::RequestLogSurface::ChatNonstream,
            0,
            0,
        );
        assert_eq!(input, None);
        assert_eq!(output, None);
    }

    #[test]
    fn route_wired_token_fields_keep_explicit_provider_usage() {
        let (input, output) = token_fields_for_safe_request_log(
            "openai",
            super::super::request_log::RequestLogSurface::ChatNonstream,
            11,
            7,
        );
        assert_eq!(input, Some(11));
        assert_eq!(output, Some(7));
        let (emb_in, emb_out) = token_fields_for_safe_request_log(
            "openai",
            super::super::request_log::RequestLogSurface::Embeddings,
            9,
            0,
        );
        assert_eq!(emb_in, Some(9));
        assert_eq!(emb_out, Some(0));
        let (blocked_in, blocked_out) = token_fields_for_safe_request_log(
            "custom_http",
            super::super::request_log::RequestLogSurface::ChatNonstream,
            11,
            7,
        );
        assert_eq!(blocked_in, None);
        assert_eq!(blocked_out, None);
        assert!(!safe_budget_reason_code(BudgetEnforcementDecision::HardStopped).contains("sk-"));
    }

    #[test]
    fn custom_http_and_unknown_formats_fail_closed_for_economics() {
        let custom = ProviderCapabilityView {
            api_format: ProviderApiFormat::CustomHttp,
            catalogue_available: true,
            supports_chat: CapabilityTriState::Unsupported,
            supports_responses: CapabilityTriState::Unsupported,
            supports_streaming: CapabilityTriState::Unsupported,
            supports_embeddings: CapabilityTriState::Unsupported,
            supports_tools: CapabilityTriState::Unsupported,
            supports_failover: CapabilityTriState::Unsupported,
            supports_cache_eligibility: CapabilityTriState::Unsupported,
            supports_usage_tokens: CapabilityTriState::Unsupported,
        };
        assert_eq!(
            decide_usage_extraction(
                &custom,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                Some((1, 1))
            ),
            UsageExtractionDecision::UnsupportedSurface
        );
    }
}
