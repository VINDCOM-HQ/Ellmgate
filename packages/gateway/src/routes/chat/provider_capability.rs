#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderApiFormat {
    OpenAiCompatible,
    AnthropicMessages,
    GeminiOpenAiCompat,
    GeminiNative,
    Ollama,
    LocalOpenAiCompatible,
    CustomHttp,
    Unsupported,
    Unknown,
}

impl ProviderApiFormat {
    pub(crate) fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "openai_compatible" | "openai-compatible" => Self::OpenAiCompatible,
            "anthropic_messages" | "anthropic-messages" => Self::AnthropicMessages,
            "gemini_openai_compat" | "gemini-openai-compat" => Self::GeminiOpenAiCompat,
            "gemini_native" | "gemini-native" => Self::GeminiNative,
            "ollama" => Self::Ollama,
            "local_openai_compatible" | "local-openai-compatible" => Self::LocalOpenAiCompatible,
            "custom_http" | "custom-http" => Self::CustomHttp,
            "unsupported" => Self::Unsupported,
            "" => Self::Unknown,
            other if other.contains("openai") || other.contains("compatible") => {
                Self::OpenAiCompatible
            }
            other if other.contains("anthropic") || other.contains("messages") => {
                Self::AnthropicMessages
            }
            other if other.contains("ollama") => Self::Ollama,
            other if other.contains("gemini") && other.contains("openai") => {
                Self::GeminiOpenAiCompat
            }
            other if other.contains("gemini") || other.contains("google") => Self::GeminiNative,
            _ => Self::Unknown,
        }
    }

    #[cfg(test)]
    pub(crate) fn is_openai_shaped(self) -> bool {
        matches!(
            self,
            Self::OpenAiCompatible
                | Self::GeminiOpenAiCompat
                | Self::LocalOpenAiCompatible
                | Self::Ollama
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CapabilityTriState {
    Supported,
    Unsupported,
    Unknown,
}

impl CapabilityTriState {
    #[cfg(test)]
    pub(crate) fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).unwrap_or("") {
            "supported" | "true" | "1" | "yes" => Self::Supported,
            "unsupported" | "false" | "0" | "no" => Self::Unsupported,
            _ => Self::Unknown,
        }
    }

    pub(crate) fn is_supported(self) -> bool {
        matches!(self, Self::Supported)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GatewayCapabilitySurface {
    ChatCompletionsNonstream,
    ChatCompletionsStream,
    ResponsesNonstream,
    ResponsesStream,
    Embeddings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SurfaceSupportDecision {
    Supported,
    Unsupported,
    UnknownCapability,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ProviderCapabilityView {
    pub api_format: ProviderApiFormat,
    pub catalogue_available: bool,
    pub supports_chat: CapabilityTriState,
    pub supports_responses: CapabilityTriState,
    pub supports_streaming: CapabilityTriState,
    pub supports_embeddings: CapabilityTriState,
    pub supports_tools: CapabilityTriState,
    pub supports_failover: CapabilityTriState,
    pub supports_cache_eligibility: CapabilityTriState,
    pub supports_usage_tokens: CapabilityTriState,
}

impl ProviderCapabilityView {
    pub(crate) fn unknown(api_format: ProviderApiFormat) -> Self {
        Self {
            api_format,
            catalogue_available: false,
            supports_chat: CapabilityTriState::Unknown,
            supports_responses: CapabilityTriState::Unknown,
            supports_streaming: CapabilityTriState::Unknown,
            supports_embeddings: CapabilityTriState::Unknown,
            supports_tools: CapabilityTriState::Unknown,
            supports_failover: CapabilityTriState::Unknown,
            supports_cache_eligibility: CapabilityTriState::Unknown,
            supports_usage_tokens: CapabilityTriState::Unknown,
        }
    }
}

pub(crate) fn decide_surface_support(
    view: &ProviderCapabilityView,
    surface: GatewayCapabilitySurface,
) -> SurfaceSupportDecision {
    if !view.catalogue_available {
        return SurfaceSupportDecision::Unsupported;
    }
    if matches!(view.api_format, ProviderApiFormat::Unsupported) {
        return SurfaceSupportDecision::Unsupported;
    }
    if matches!(view.api_format, ProviderApiFormat::Unknown) {
        return SurfaceSupportDecision::UnknownCapability;
    }

    let required = match surface {
        GatewayCapabilitySurface::ChatCompletionsNonstream => view.supports_chat,
        GatewayCapabilitySurface::ChatCompletionsStream => {
            combine_required(view.supports_chat, view.supports_streaming)
        }
        GatewayCapabilitySurface::ResponsesNonstream => view.supports_responses,
        GatewayCapabilitySurface::ResponsesStream => {
            combine_required(view.supports_responses, view.supports_streaming)
        }
        GatewayCapabilitySurface::Embeddings => view.supports_embeddings,
    };

    match required {
        CapabilityTriState::Supported => SurfaceSupportDecision::Supported,
        CapabilityTriState::Unsupported => SurfaceSupportDecision::Unsupported,
        CapabilityTriState::Unknown => SurfaceSupportDecision::UnknownCapability,
    }
}

fn combine_required(a: CapabilityTriState, b: CapabilityTriState) -> CapabilityTriState {
    if a == CapabilityTriState::Unsupported || b == CapabilityTriState::Unsupported {
        return CapabilityTriState::Unsupported;
    }
    if a == CapabilityTriState::Unknown || b == CapabilityTriState::Unknown {
        return CapabilityTriState::Unknown;
    }
    CapabilityTriState::Supported
}

pub(crate) fn decide_failover_compatibility(
    primary: &ProviderCapabilityView,
    fallback: &ProviderCapabilityView,
    surface: GatewayCapabilitySurface,
) -> SurfaceSupportDecision {
    let primary_decision = decide_surface_support(primary, surface);
    let fallback_decision = decide_surface_support(fallback, surface);
    if primary_decision != SurfaceSupportDecision::Supported
        || fallback_decision != SurfaceSupportDecision::Supported
    {
        if primary_decision == SurfaceSupportDecision::Unsupported
            || fallback_decision == SurfaceSupportDecision::Unsupported
        {
            return SurfaceSupportDecision::Unsupported;
        }
        return SurfaceSupportDecision::UnknownCapability;
    }
    if primary.api_format != fallback.api_format {
        return SurfaceSupportDecision::Unsupported;
    }
    if primary.supports_tools != fallback.supports_tools {
        return SurfaceSupportDecision::Unsupported;
    }
    if primary.supports_streaming != fallback.supports_streaming {
        return SurfaceSupportDecision::Unsupported;
    }
    match (primary.supports_failover, fallback.supports_failover) {
        (CapabilityTriState::Unsupported, _) | (_, CapabilityTriState::Unsupported) => {
            return SurfaceSupportDecision::Unsupported;
        }
        (CapabilityTriState::Unknown, _) | (_, CapabilityTriState::Unknown) => {
            return SurfaceSupportDecision::UnknownCapability;
        }
        (CapabilityTriState::Supported, CapabilityTriState::Supported) => {}
    }
    SurfaceSupportDecision::Supported
}

#[cfg(test)]
pub(crate) fn decide_exact_cache_capability(
    view: &ProviderCapabilityView,
) -> SurfaceSupportDecision {
    if matches!(view.api_format, ProviderApiFormat::Unsupported) {
        return SurfaceSupportDecision::Unsupported;
    }
    if matches!(view.api_format, ProviderApiFormat::Unknown) || !view.api_format.is_openai_shaped()
    {
        return SurfaceSupportDecision::UnknownCapability;
    }
    match view.supports_cache_eligibility {
        CapabilityTriState::Supported => SurfaceSupportDecision::Supported,
        CapabilityTriState::Unsupported => SurfaceSupportDecision::Unsupported,
        CapabilityTriState::Unknown => SurfaceSupportDecision::UnknownCapability,
    }
}

pub(crate) fn safe_unsupported_copy(decision: SurfaceSupportDecision) -> &'static str {
    match decision {
        SurfaceSupportDecision::Supported => {
            "Provider/model is eligible for this Gateway surface under the capability contract."
        }
        SurfaceSupportDecision::Unsupported => {
            "This provider/model combination is not supported for the requested Gateway surface."
        }
        SurfaceSupportDecision::UnknownCapability => {
            "Provider/model capability is unknown for the requested Gateway surface; unknown is not treated as supported."
        }
    }
}

pub(crate) fn reason_code_for_decision(decision: SurfaceSupportDecision) -> &'static str {
    match decision {
        SurfaceSupportDecision::Supported => "capability_supported",
        SurfaceSupportDecision::Unsupported => "capability_unsupported",
        SurfaceSupportDecision::UnknownCapability => "capability_unknown",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct RequestCapabilityHints {
    pub requires_tools: bool,
    pub requires_json_schema: bool,
    pub requires_vision: bool,
}

pub(crate) fn api_format_for_provider_id(provider_id: &str) -> ProviderApiFormat {
    match provider_id.trim().to_ascii_lowercase().as_str() {
        "openai" | "openai-compatible" | "groq" | "cerebras" | "deepinfra" | "mistral"
        | "perplexity" | "togetherai" | "openrouter" | "deepseek" | "vercel" | "xai"
        | "fireworks-ai" | "azure" => ProviderApiFormat::OpenAiCompatible,
        "ollama" => ProviderApiFormat::Ollama,
        "anthropic" => ProviderApiFormat::AnthropicMessages,
        "google" | "google-vertex" => ProviderApiFormat::GeminiNative,
        "cohere" | "amazon-bedrock" => ProviderApiFormat::OpenAiCompatible,
        "custom_http" | "custom-http" => ProviderApiFormat::CustomHttp,
        "unsupported" => ProviderApiFormat::Unsupported,
        "" => ProviderApiFormat::Unknown,
        other => ProviderApiFormat::parse(other),
    }
}

pub(crate) fn capability_view_for_runtime(
    provider_id: &str,
    adapter_present: bool,
    allowlisted: bool,
) -> ProviderCapabilityView {
    if !allowlisted {
        return ProviderCapabilityView {
            api_format: api_format_for_provider_id(provider_id),
            catalogue_available: false,
            ..ProviderCapabilityView::unknown(api_format_for_provider_id(provider_id))
        };
    }
    if !adapter_present {
        let format = api_format_for_provider_id(provider_id);
        return ProviderCapabilityView {
            api_format: if matches!(format, ProviderApiFormat::Unknown) {
                ProviderApiFormat::Unsupported
            } else {
                format
            },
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
    }

    let api_format = api_format_for_provider_id(provider_id);
    match api_format {
        ProviderApiFormat::CustomHttp | ProviderApiFormat::Unsupported => ProviderCapabilityView {
            api_format,
            catalogue_available: true,
            supports_chat: CapabilityTriState::Unsupported,
            supports_responses: CapabilityTriState::Unsupported,
            supports_streaming: CapabilityTriState::Unsupported,
            supports_embeddings: CapabilityTriState::Unsupported,
            supports_tools: CapabilityTriState::Unsupported,
            supports_failover: CapabilityTriState::Unsupported,
            supports_cache_eligibility: CapabilityTriState::Unsupported,
            supports_usage_tokens: CapabilityTriState::Unsupported,
        },
        ProviderApiFormat::Unknown => ProviderCapabilityView::unknown(api_format).with_catalogue(),
        ProviderApiFormat::OpenAiCompatible
        | ProviderApiFormat::GeminiOpenAiCompat
        | ProviderApiFormat::LocalOpenAiCompatible
        | ProviderApiFormat::Ollama => ProviderCapabilityView {
            api_format,
            catalogue_available: true,
            supports_chat: CapabilityTriState::Supported,
            supports_responses: CapabilityTriState::Supported,
            supports_streaming: CapabilityTriState::Supported,
            supports_embeddings: CapabilityTriState::Supported,
            supports_tools: CapabilityTriState::Supported,
            supports_failover: CapabilityTriState::Supported,
            supports_cache_eligibility: CapabilityTriState::Supported,
            supports_usage_tokens: CapabilityTriState::Supported,
        },
        ProviderApiFormat::AnthropicMessages | ProviderApiFormat::GeminiNative => {
            ProviderCapabilityView {
                api_format,
                catalogue_available: true,
                supports_chat: CapabilityTriState::Supported,
                supports_responses: CapabilityTriState::Supported,
                supports_streaming: CapabilityTriState::Supported,
                supports_embeddings: CapabilityTriState::Unsupported,
                supports_tools: CapabilityTriState::Supported,
                supports_failover: CapabilityTriState::Supported,
                supports_cache_eligibility: CapabilityTriState::Unknown,
                supports_usage_tokens: CapabilityTriState::Supported,
            }
        }
    }
}

impl ProviderCapabilityView {
    fn with_catalogue(mut self) -> Self {
        self.catalogue_available = true;
        self
    }
}

pub(crate) fn decide_request_capability(
    view: &ProviderCapabilityView,
    surface: GatewayCapabilitySurface,
    hints: RequestCapabilityHints,
) -> SurfaceSupportDecision {
    let base = decide_surface_support(view, surface);
    if base != SurfaceSupportDecision::Supported {
        return base;
    }
    if hints.requires_tools && !view.supports_tools.is_supported() {
        return if view.supports_tools == CapabilityTriState::Unsupported {
            SurfaceSupportDecision::Unsupported
        } else {
            SurfaceSupportDecision::UnknownCapability
        };
    }
    if hints.requires_json_schema
        && matches!(
            view.api_format,
            ProviderApiFormat::Unknown
                | ProviderApiFormat::Unsupported
                | ProviderApiFormat::CustomHttp
        )
    {
        return SurfaceSupportDecision::UnknownCapability;
    }
    if hints.requires_vision
        && matches!(
            view.api_format,
            ProviderApiFormat::Unknown
                | ProviderApiFormat::Unsupported
                | ProviderApiFormat::CustomHttp
        )
    {
        return SurfaceSupportDecision::UnknownCapability;
    }
    SurfaceSupportDecision::Supported
}

pub(crate) struct CapabilityCheck {
    pub(crate) surface: GatewayCapabilitySurface,
    pub(crate) hints: RequestCapabilityHints,
    pub(crate) request_id: uuid::Uuid,
    pub(crate) request_log_surface: Option<super::request_log::RequestLogSurface>,
}

pub(crate) fn enforce_runtime_capability(
    admin: std::sync::Arc<dyn crate::admin::AdminClient>,
    authed: &crate::auth_context::AuthContext,
    providers: &crate::providers::ProviderRegistry,
    selected: &crate::admin::ModelInfo,
    check: CapabilityCheck,
) -> Result<(), crate::error::GatewayError> {
    let CapabilityCheck {
        surface,
        hints,
        request_id,
        request_log_surface,
    } = check;
    let adapter_present = providers.get(&selected.provider_id).is_some();
    let view = capability_view_for_runtime(&selected.provider_id, adapter_present, true);
    let decision = decide_request_capability(&view, surface, hints);
    if decision == SurfaceSupportDecision::Supported {
        return Ok(());
    }
    let reason = reason_code_for_decision(decision);
    let _ = safe_unsupported_copy(decision);
    if let Some(log_surface) = request_log_surface {
        super::request_log::enqueue_pre_dispatch_deny_request_log(
            admin,
            authed,
            &super::request_log::PreDispatchDenial {
                selected,
                request_id,
                surface: log_surface,
                outcome: "client_error",
                error_class: "capability",
                safe_code: reason,
                latency_ms: None,
            },
        );
    }
    Err(crate::error::GatewayError::NotSupported)
}

pub(crate) fn failover_surface_from_config_surface(
    surface: &str,
) -> Option<GatewayCapabilitySurface> {
    match surface {
        "chat_completions_nonstream" => Some(GatewayCapabilitySurface::ChatCompletionsNonstream),
        "chat_completions_stream" => Some(GatewayCapabilitySurface::ChatCompletionsStream),
        "responses_nonstream" => Some(GatewayCapabilitySurface::ResponsesNonstream),
        "responses_stream" => Some(GatewayCapabilitySurface::ResponsesStream),
        _ => None,
    }
}

pub(crate) fn enforce_failover_capability_compatibility(
    providers: &crate::providers::ProviderRegistry,
    primary: &crate::admin::ModelInfo,
    fallback: &crate::admin::ModelInfo,
    surface: GatewayCapabilitySurface,
) -> bool {
    let primary_view = capability_view_for_runtime(
        &primary.provider_id,
        providers.get(&primary.provider_id).is_some(),
        true,
    );
    let fallback_view = capability_view_for_runtime(
        &fallback.provider_id,
        providers.get(&fallback.provider_id).is_some(),
        true,
    );
    decide_failover_compatibility(&primary_view, &fallback_view, surface)
        == SurfaceSupportDecision::Supported
}

#[cfg(test)]
mod tests {
    use super::*;

    fn openai_chat_view() -> ProviderCapabilityView {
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

    #[test]
    fn unknown_capability_is_not_treated_as_supported() {
        let mut view = openai_chat_view();
        view.supports_streaming = CapabilityTriState::Unknown;
        assert_eq!(
            decide_surface_support(&view, GatewayCapabilitySurface::ChatCompletionsStream),
            SurfaceSupportDecision::UnknownCapability
        );
        assert!(!safe_unsupported_copy(SurfaceSupportDecision::UnknownCapability).is_empty());
        assert!(!safe_unsupported_copy(SurfaceSupportDecision::UnknownCapability).contains("sk-"));
    }

    #[test]
    fn failover_rejects_incompatible_api_formats() {
        let primary = openai_chat_view();
        let mut fallback = openai_chat_view();
        fallback.api_format = ProviderApiFormat::AnthropicMessages;
        assert_eq!(
            decide_failover_compatibility(
                &primary,
                &fallback,
                GatewayCapabilitySurface::ChatCompletionsNonstream
            ),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn failover_unknown_capability_is_not_supported_and_catalogue_is_separate() {
        let primary = openai_chat_view();
        let mut fallback = openai_chat_view();
        fallback.supports_failover = CapabilityTriState::Unknown;
        fallback.catalogue_available = true;
        assert_eq!(
            decide_failover_compatibility(
                &primary,
                &fallback,
                GatewayCapabilitySurface::ChatCompletionsNonstream
            ),
            SurfaceSupportDecision::UnknownCapability
        );
        assert!(fallback.catalogue_available);
        assert!(!fallback.supports_failover.is_supported());

        let mut unsupported = openai_chat_view();
        unsupported.supports_failover = CapabilityTriState::Unsupported;
        assert_eq!(
            decide_failover_compatibility(
                &primary,
                &unsupported,
                GatewayCapabilitySurface::ChatCompletionsNonstream
            ),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn catalogue_available_without_adapter_is_not_runtime_support() {
        let view = capability_view_for_runtime("openai", false, true);
        assert!(view.catalogue_available);
        assert_eq!(
            decide_surface_support(&view, GatewayCapabilitySurface::ChatCompletionsNonstream),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn custom_http_and_unknown_provider_fail_closed() {
        let custom = capability_view_for_runtime("custom_http", true, true);
        assert_eq!(
            decide_surface_support(&custom, GatewayCapabilitySurface::ChatCompletionsNonstream),
            SurfaceSupportDecision::Unsupported
        );
        let unknown = capability_view_for_runtime("mystery-vendor", true, true);
        assert_eq!(
            decide_surface_support(&unknown, GatewayCapabilitySurface::ChatCompletionsNonstream),
            SurfaceSupportDecision::UnknownCapability
        );
        assert_eq!(
            reason_code_for_decision(SurfaceSupportDecision::UnknownCapability),
            "capability_unknown"
        );
        assert!(!safe_unsupported_copy(SurfaceSupportDecision::Unsupported).contains("prompt"));
        assert!(!safe_unsupported_copy(SurfaceSupportDecision::Unsupported).contains("sk-"));
    }

    #[test]
    fn anthropic_embeddings_unsupported_while_chat_supported() {
        let view = capability_view_for_runtime("anthropic", true, true);
        assert_eq!(
            decide_surface_support(&view, GatewayCapabilitySurface::ChatCompletionsNonstream),
            SurfaceSupportDecision::Supported
        );
        assert_eq!(
            decide_surface_support(&view, GatewayCapabilitySurface::Embeddings),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn tools_hint_fails_closed_when_tools_unsupported() {
        let mut view = openai_chat_view();
        view.supports_tools = CapabilityTriState::Unsupported;
        assert_eq!(
            decide_request_capability(
                &view,
                GatewayCapabilitySurface::ChatCompletionsNonstream,
                RequestCapabilityHints {
                    requires_tools: true,
                    ..RequestCapabilityHints::default()
                }
            ),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn failover_skips_custom_http_candidate() {
        let primary = capability_view_for_runtime("openai", true, true);
        let fallback = capability_view_for_runtime("custom_http", true, true);
        assert_eq!(
            decide_failover_compatibility(
                &primary,
                &fallback,
                GatewayCapabilitySurface::ChatCompletionsNonstream
            ),
            SurfaceSupportDecision::Unsupported
        );
    }

    #[test]
    fn exact_cache_requires_openai_shaped_and_supported_cache_flag() {
        let mut view = openai_chat_view();
        view.supports_cache_eligibility = CapabilityTriState::Unknown;
        assert_eq!(
            decide_exact_cache_capability(&view),
            SurfaceSupportDecision::UnknownCapability
        );
        view.supports_cache_eligibility = CapabilityTriState::Supported;
        assert_eq!(
            decide_exact_cache_capability(&view),
            SurfaceSupportDecision::Supported
        );
    }

    #[test]
    fn parse_api_format_is_conservative() {
        assert_eq!(
            ProviderApiFormat::parse("openai-compatible"),
            ProviderApiFormat::OpenAiCompatible
        );
        assert_eq!(ProviderApiFormat::parse(""), ProviderApiFormat::Unknown);
        assert_eq!(
            ProviderApiFormat::parse("mystery-vendor"),
            ProviderApiFormat::Unknown
        );
    }

    #[test]
    fn fireworks_is_an_openai_compatible_provider() {
        assert_eq!(
            api_format_for_provider_id("fireworks-ai"),
            ProviderApiFormat::OpenAiCompatible
        );
    }
}
