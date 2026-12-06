use sha2::{Digest, Sha256};

pub(crate) const EXACT_CACHE_SURFACE_CHAT_NONSTREAM: &str = "chat_completions_nonstream";
pub(crate) const EXACT_CACHE_POLICY_VERSION: &str = "exact-cache-v1";
pub(crate) const EXACT_CACHE_TTL_DEFAULT_SEC: u64 = 60;
pub(crate) const EXACT_CACHE_TTL_MAX_SEC: u64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExactCacheIneligibilityReason {
    FeatureDisabled,
    UnsupportedSurface,
    StreamingNotSupported,
    MissingTenant,
    MissingIntegrationKey,
    MissingProvider,
    MissingModel,
    ClientAuthorityRejected,
    ToolsPresent,
    ToolChoicePresent,
    ToolMessagePresent,
    AttachmentsPresent,
    RemoteImagesPresent,
    McpPresent,
    DeclarativePluginsPresent,
    ToolPreferencesEnabled,
    ResponseNotCacheable,
    TtlOutOfBounds,
    StorageUnavailable,
    IncompatibleApiFormat,
    UnknownCapability,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ExactCacheEligibilityInput<'a> {
    pub enabled: bool,
    pub surface: &'a str,
    pub stream: bool,
    pub tenant_id: Option<&'a str>,
    pub trusted_integration_key_id: Option<&'a str>,
    pub provider_id: Option<&'a str>,
    pub model_id: Option<&'a str>,
    pub client_supplied_tenant_id: Option<&'a str>,
    pub client_supplied_user_id: Option<&'a str>,
    pub client_supplied_cache_authority: Option<&'a str>,
    pub has_tools: bool,
    pub has_tool_choice: bool,
    pub has_tool_message: bool,
    pub has_attachments: bool,
    pub has_remote_images: bool,
    pub has_mcp: bool,
    pub has_declarative_plugins: bool,
    pub has_enabled_tool_preferences: bool,
    pub ttl_sec: u64,
    pub api_format: Option<&'a str>,
    pub cache_capability: Option<&'a str>,
    pub normalisation_version: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ExactCacheKeyMaterial<'a> {
    pub tenant_id: &'a str,
    pub surface: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub integration_key_safe_ref: Option<&'a str>,
    pub policy_version: &'a str,
    pub api_format: &'a str,
    pub normalisation_version: &'a str,
    pub ttl_sec: u64,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub top_p: Option<f32>,
    pub presence_penalty: Option<f32>,
    pub frequency_penalty: Option<f32>,
    pub seed: Option<i64>,
    pub reasoning_effort: Option<&'a str>,
    pub thinking_budget: Option<u32>,
    pub stop_canonical: Option<&'a str>,
    pub response_format_canonical: Option<&'a str>,
    pub persona_id: Option<&'a str>,
    pub persona_name: Option<&'a str>,
    pub skill_names_canonical: Option<&'a str>,
    pub system_override_hash: Option<&'a str>,
    pub messages_canonical_hash: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ExactCacheSafeKey {
    pub key: String,
    pub request_hash: String,
    pub tenant_id: String,
    pub surface: String,
    pub provider_id: String,
    pub model_id: String,
    pub policy_version: String,
    pub ttl_sec: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ExactCacheDecision {
    Disabled,
    Ineligible {
        reason: ExactCacheIneligibilityReason,
    },
    Eligible {
        key: ExactCacheSafeKey,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExactCacheResponseClass {
    Success,
    Error,
    PolicyDenied,
    AuthFailure,
    BudgetExceeded,
    RateLimited,
    Cancelled,
    Unknown,
}

pub(crate) fn exact_cache_runtime_enabled_from(raw: Option<&str>) -> bool {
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

pub(crate) fn clamp_exact_cache_ttl_sec(
    ttl_sec: u64,
) -> Result<u64, ExactCacheIneligibilityReason> {
    if ttl_sec == 0 || ttl_sec > EXACT_CACHE_TTL_MAX_SEC {
        return Err(ExactCacheIneligibilityReason::TtlOutOfBounds);
    }
    Ok(ttl_sec.min(EXACT_CACHE_TTL_MAX_SEC))
}

pub(crate) fn default_exact_cache_ttl_sec() -> u64 {
    EXACT_CACHE_TTL_DEFAULT_SEC
}

fn non_empty(value: Option<&str>) -> bool {
    value.map(str::trim).filter(|s| !s.is_empty()).is_some()
}

pub(crate) fn normalize_integration_key_safe_ref(
    raw: &str,
) -> Result<String, ExactCacheIneligibilityReason> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed.starts_with("igk_")
        || trimmed.contains("sk-")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(ExactCacheIneligibilityReason::MissingIntegrationKey);
    }
    Ok(trimmed.to_ascii_lowercase())
}

pub(crate) const EXACT_CACHE_STORAGE_BLOCKER: &str = "exact response body storage would persist provider completions; no approved safe cache-value representation without raw response bodies";

pub(crate) fn exact_cache_storage_ready() -> bool {
    false
}

pub(crate) fn exact_cache_runtime_ready() -> bool {
    false
}

pub(crate) fn evaluate_exact_cache_eligibility(
    input: &ExactCacheEligibilityInput<'_>,
) -> Result<(), ExactCacheIneligibilityReason> {
    if !input.enabled {
        return Err(ExactCacheIneligibilityReason::FeatureDisabled);
    }
    if input.surface != EXACT_CACHE_SURFACE_CHAT_NONSTREAM {
        return Err(ExactCacheIneligibilityReason::UnsupportedSurface);
    }
    if input.stream {
        return Err(ExactCacheIneligibilityReason::StreamingNotSupported);
    }
    if !non_empty(input.tenant_id) {
        return Err(ExactCacheIneligibilityReason::MissingTenant);
    }
    if !non_empty(input.trusted_integration_key_id) {
        return Err(ExactCacheIneligibilityReason::MissingIntegrationKey);
    }
    if let Some(key) = input.trusted_integration_key_id {
        normalize_integration_key_safe_ref(key)?;
    }
    if non_empty(input.client_supplied_tenant_id)
        || non_empty(input.client_supplied_user_id)
        || non_empty(input.client_supplied_cache_authority)
    {
        return Err(ExactCacheIneligibilityReason::ClientAuthorityRejected);
    }
    if !non_empty(input.provider_id) {
        return Err(ExactCacheIneligibilityReason::MissingProvider);
    }
    if !non_empty(input.model_id) {
        return Err(ExactCacheIneligibilityReason::MissingModel);
    }
    if input.has_tools {
        return Err(ExactCacheIneligibilityReason::ToolsPresent);
    }
    if input.has_tool_choice {
        return Err(ExactCacheIneligibilityReason::ToolChoicePresent);
    }
    if input.has_tool_message {
        return Err(ExactCacheIneligibilityReason::ToolMessagePresent);
    }
    if input.has_attachments {
        return Err(ExactCacheIneligibilityReason::AttachmentsPresent);
    }
    if input.has_remote_images {
        return Err(ExactCacheIneligibilityReason::RemoteImagesPresent);
    }
    if input.has_mcp {
        return Err(ExactCacheIneligibilityReason::McpPresent);
    }
    if input.has_declarative_plugins {
        return Err(ExactCacheIneligibilityReason::DeclarativePluginsPresent);
    }
    if input.has_enabled_tool_preferences {
        return Err(ExactCacheIneligibilityReason::ToolPreferencesEnabled);
    }
    let api_format =
        super::provider_capability::ProviderApiFormat::parse(input.api_format.unwrap_or(""));
    let cache_capability =
        super::provider_capability::CapabilityTriState::parse(input.cache_capability);
    let capability_view = super::provider_capability::ProviderCapabilityView {
        api_format,
        catalogue_available: true,
        supports_chat: super::provider_capability::CapabilityTriState::Supported,
        supports_responses: super::provider_capability::CapabilityTriState::Unknown,
        supports_streaming: super::provider_capability::CapabilityTriState::Unknown,
        supports_embeddings: super::provider_capability::CapabilityTriState::Unknown,
        supports_tools: super::provider_capability::CapabilityTriState::Unknown,
        supports_failover: super::provider_capability::CapabilityTriState::Unknown,
        supports_cache_eligibility: cache_capability,
        supports_usage_tokens: super::provider_capability::CapabilityTriState::Unknown,
    };
    match super::provider_capability::decide_exact_cache_capability(&capability_view) {
        super::provider_capability::SurfaceSupportDecision::Supported => {}
        super::provider_capability::SurfaceSupportDecision::Unsupported => {
            return Err(ExactCacheIneligibilityReason::IncompatibleApiFormat);
        }
        super::provider_capability::SurfaceSupportDecision::UnknownCapability => {
            return Err(ExactCacheIneligibilityReason::UnknownCapability);
        }
    }
    if input
        .normalisation_version
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
    {
        return Err(ExactCacheIneligibilityReason::UnknownCapability);
    }
    clamp_exact_cache_ttl_sec(input.ttl_sec)?;
    Ok(())
}

pub(crate) fn evaluate_exact_cache_response_eligibility(
    class: ExactCacheResponseClass,
) -> Result<(), ExactCacheIneligibilityReason> {
    match class {
        ExactCacheResponseClass::Success => Ok(()),
        _ => Err(ExactCacheIneligibilityReason::ResponseNotCacheable),
    }
}

pub(crate) fn hash_canonical_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex::encode(digest)
}

pub(crate) fn hash_canonical_text(text: &str) -> String {
    hash_canonical_bytes(text.as_bytes())
}

pub(crate) fn build_exact_cache_safe_key(
    material: &ExactCacheKeyMaterial<'_>,
) -> ExactCacheSafeKey {
    let mut request_hasher = Sha256::new();
    request_hasher.update(material.surface.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.provider_id.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.model_id.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.policy_version.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.api_format.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.normalisation_version.as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.ttl_sec.to_string().as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.temperature).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.max_tokens).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.top_p).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.presence_penalty).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.frequency_penalty).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.seed).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.reasoning_effort.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(format!("{:?}", material.thinking_budget).as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.stop_canonical.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.response_format_canonical.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.persona_id.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.persona_name.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.skill_names_canonical.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.system_override_hash.unwrap_or("").as_bytes());
    request_hasher.update(b"|");
    request_hasher.update(material.messages_canonical_hash.as_bytes());
    let request_hash = hex::encode(request_hasher.finalize());

    let ik = material
        .integration_key_safe_ref
        .and_then(|raw| normalize_integration_key_safe_ref(raw).ok())
        .unwrap_or_else(|| "none".to_string());
    let key = format!(
        "v1|tenant={}|surface={}|provider={}|model={}|ik={}|policy={}|api={}|norm={}|ttl={}|req={}",
        material.tenant_id,
        material.surface,
        material.provider_id,
        material.model_id,
        ik,
        material.policy_version,
        material.api_format,
        material.normalisation_version,
        material.ttl_sec,
        request_hash
    );

    ExactCacheSafeKey {
        key,
        request_hash,
        tenant_id: material.tenant_id.to_string(),
        surface: material.surface.to_string(),
        provider_id: material.provider_id.to_string(),
        model_id: material.model_id.to_string(),
        policy_version: material.policy_version.to_string(),
        ttl_sec: material.ttl_sec,
    }
}

pub(crate) fn decide_exact_cache(
    eligibility: &ExactCacheEligibilityInput<'_>,
    material: &ExactCacheKeyMaterial<'_>,
) -> ExactCacheDecision {
    if !eligibility.enabled {
        return ExactCacheDecision::Disabled;
    }
    match evaluate_exact_cache_eligibility(eligibility) {
        Ok(()) => ExactCacheDecision::Eligible {
            key: build_exact_cache_safe_key(material),
        },
        Err(reason) => ExactCacheDecision::Ineligible { reason },
    }
}

pub(crate) fn decide_exact_cache_with_storage_gate(
    eligibility: &ExactCacheEligibilityInput<'_>,
    material: &ExactCacheKeyMaterial<'_>,
) -> ExactCacheDecision {
    if !exact_cache_storage_ready() || !exact_cache_runtime_ready() {
        if !eligibility.enabled {
            return ExactCacheDecision::Disabled;
        }
        return ExactCacheDecision::Ineligible {
            reason: ExactCacheIneligibilityReason::StorageUnavailable,
        };
    }
    decide_exact_cache(eligibility, material)
}

pub(crate) fn safe_key_exposes_forbidden_raw(key: &ExactCacheSafeKey, forbidden: &[&str]) -> bool {
    forbidden.iter().any(|needle| {
        !needle.is_empty()
            && (key.key.contains(needle)
                || key.request_hash.contains(needle)
                || key.tenant_id.contains(needle)
                || key.provider_id.contains(needle)
                || key.model_id.contains(needle))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eligible_input() -> ExactCacheEligibilityInput<'static> {
        ExactCacheEligibilityInput {
            enabled: true,
            surface: EXACT_CACHE_SURFACE_CHAT_NONSTREAM,
            stream: false,
            tenant_id: Some("11111111-1111-4111-8111-111111111111"),
            trusted_integration_key_id: Some("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
            provider_id: Some("openai"),
            model_id: Some("gpt-4o"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_cache_authority: None,
            has_tools: false,
            has_tool_choice: false,
            has_tool_message: false,
            has_attachments: false,
            has_remote_images: false,
            has_mcp: false,
            has_declarative_plugins: false,
            has_enabled_tool_preferences: false,
            ttl_sec: EXACT_CACHE_TTL_DEFAULT_SEC,
            api_format: Some("openai_compatible"),
            cache_capability: Some("supported"),
            normalisation_version: Some("provider-capability-v1"),
        }
    }

    fn base_material<'a>(messages_hash: &'a str) -> ExactCacheKeyMaterial<'a> {
        ExactCacheKeyMaterial {
            tenant_id: "11111111-1111-4111-8111-111111111111",
            surface: EXACT_CACHE_SURFACE_CHAT_NONSTREAM,
            provider_id: "openai",
            model_id: "gpt-4o",
            integration_key_safe_ref: Some("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
            policy_version: EXACT_CACHE_POLICY_VERSION,
            api_format: "openai_compatible",
            normalisation_version: "provider-capability-v1",
            ttl_sec: EXACT_CACHE_TTL_DEFAULT_SEC,
            temperature: Some(0.2),
            max_tokens: Some(128),
            top_p: None,
            presence_penalty: None,
            frequency_penalty: None,
            seed: None,
            reasoning_effort: None,
            thinking_budget: None,
            stop_canonical: None,
            response_format_canonical: None,
            persona_id: None,
            persona_name: None,
            skill_names_canonical: None,
            system_override_hash: None,
            messages_canonical_hash: messages_hash,
        }
    }

    #[test]
    fn feature_flag_defaults_off() {
        assert!(!exact_cache_runtime_enabled_from(None));
        assert!(!exact_cache_runtime_enabled_from(Some("")));
        assert!(!exact_cache_runtime_enabled_from(Some("false")));
        assert!(!exact_cache_runtime_enabled_from(Some("0")));
        assert!(!exact_cache_runtime_enabled_from(Some("off")));
        assert!(!exact_cache_runtime_enabled_from(Some("yes")));
        assert!(exact_cache_runtime_enabled_from(Some("true")));
        assert!(exact_cache_runtime_enabled_from(Some("1")));
        assert!(exact_cache_runtime_enabled_from(Some("ON")));
    }

    #[test]
    fn allows_eligible_nonstream_chat_surface() {
        let input = eligible_input();
        assert!(evaluate_exact_cache_eligibility(&input).is_ok());
        let messages_hash = hash_canonical_text("role=user|content_hash=abc");
        let decision = decide_exact_cache(&input, &base_material(&messages_hash));
        match decision {
            ExactCacheDecision::Eligible { key } => {
                assert!(
                    key.key
                        .contains("tenant=11111111-1111-4111-8111-111111111111")
                );
                assert!(key.key.contains("surface=chat_completions_nonstream"));
                assert!(key.key.contains("provider=openai"));
                assert!(key.key.contains("model=gpt-4o"));
                assert!(key.key.contains("policy=exact-cache-v1"));
                assert_eq!(key.ttl_sec, EXACT_CACHE_TTL_DEFAULT_SEC);
            }
            other => panic!("expected eligible, got {other:?}"),
        }
    }

    #[test]
    fn rejects_streaming_and_unsupported_surfaces() {
        let mut input = eligible_input();
        input.stream = true;
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::StreamingNotSupported)
        );

        input.stream = false;
        input.surface = "chat_completions_stream";
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnsupportedSurface)
        );
        input.surface = "responses_nonstream";
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnsupportedSurface)
        );
        input.surface = "embeddings";
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnsupportedSurface)
        );
    }

    #[test]
    fn rejects_tools_attachments_mcp_and_preferences() {
        let cases = [
            (
                ExactCacheIneligibilityReason::ToolsPresent,
                ExactCacheEligibilityInput {
                    has_tools: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::ToolChoicePresent,
                ExactCacheEligibilityInput {
                    has_tool_choice: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::ToolMessagePresent,
                ExactCacheEligibilityInput {
                    has_tool_message: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::AttachmentsPresent,
                ExactCacheEligibilityInput {
                    has_attachments: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::RemoteImagesPresent,
                ExactCacheEligibilityInput {
                    has_remote_images: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::McpPresent,
                ExactCacheEligibilityInput {
                    has_mcp: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::DeclarativePluginsPresent,
                ExactCacheEligibilityInput {
                    has_declarative_plugins: true,
                    ..eligible_input()
                },
            ),
            (
                ExactCacheIneligibilityReason::ToolPreferencesEnabled,
                ExactCacheEligibilityInput {
                    has_enabled_tool_preferences: true,
                    ..eligible_input()
                },
            ),
        ];
        for (expected, input) in cases {
            assert_eq!(evaluate_exact_cache_eligibility(&input), Err(expected));
        }
    }

    #[test]
    fn rejects_missing_tenant_provider_model() {
        let mut input = eligible_input();
        input.tenant_id = None;
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingTenant)
        );
        input = eligible_input();
        input.provider_id = Some("");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingProvider)
        );
        input = eligible_input();
        input.model_id = Some("   ");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingModel)
        );
    }

    #[test]
    fn rejects_missing_or_unsafe_integration_key() {
        let mut input = eligible_input();
        input.trusted_integration_key_id = None;
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingIntegrationKey)
        );
        input = eligible_input();
        input.trusted_integration_key_id = Some("igk_live_secret_token_value");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingIntegrationKey)
        );
        input = eligible_input();
        input.trusted_integration_key_id = Some("sk-openai-raw");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::MissingIntegrationKey)
        );
    }

    #[test]
    fn rejects_client_supplied_cache_authority() {
        let cases = [
            ExactCacheEligibilityInput {
                client_supplied_tenant_id: Some("attacker-tenant"),
                ..eligible_input()
            },
            ExactCacheEligibilityInput {
                client_supplied_user_id: Some("attacker-user"),
                ..eligible_input()
            },
            ExactCacheEligibilityInput {
                client_supplied_cache_authority: Some("bypass"),
                ..eligible_input()
            },
        ];
        for input in cases {
            assert_eq!(
                evaluate_exact_cache_eligibility(&input),
                Err(ExactCacheIneligibilityReason::ClientAuthorityRejected)
            );
        }
    }

    #[test]
    fn storage_and_runtime_remain_unready() {
        assert!(!exact_cache_storage_ready());
        assert!(!exact_cache_runtime_ready());
        assert!(EXACT_CACHE_STORAGE_BLOCKER.contains("raw response bodies"));
        let messages_hash = hash_canonical_text("x");
        assert_eq!(
            decide_exact_cache_with_storage_gate(&eligible_input(), &base_material(&messages_hash)),
            ExactCacheDecision::Ineligible {
                reason: ExactCacheIneligibilityReason::StorageUnavailable
            }
        );
    }

    #[test]
    fn key_changes_when_integration_key_or_provider_changes() {
        let messages_hash = hash_canonical_text("same");
        let k1 = build_exact_cache_safe_key(&base_material(&messages_hash));
        let mut m2 = base_material(&messages_hash);
        m2.integration_key_safe_ref = Some("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
        assert_ne!(k1.key, build_exact_cache_safe_key(&m2).key);
        let mut m3 = base_material(&messages_hash);
        m3.provider_id = "anthropic";
        assert_ne!(k1.key, build_exact_cache_safe_key(&m3).key);
        let mut m4 = base_material(&messages_hash);
        m4.surface = "other_surface";
        assert_ne!(k1.key, build_exact_cache_safe_key(&m4).key);
        let mut m5 = base_material(&messages_hash);
        m5.policy_version = "exact-cache-v2";
        assert_ne!(k1.key, build_exact_cache_safe_key(&m5).key);
    }

    #[test]
    fn normalize_integration_key_safe_ref_accepts_uuid_only() {
        assert_eq!(
            normalize_integration_key_safe_ref("AAAAAAAA-bbbb-4ccc-8ddd-eeeeeeeeeeee").unwrap(),
            "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        );
        assert!(normalize_integration_key_safe_ref("igk_x").is_err());
        assert!(normalize_integration_key_safe_ref("").is_err());
    }

    #[test]
    fn never_caches_non_success_responses() {
        for class in [
            ExactCacheResponseClass::Error,
            ExactCacheResponseClass::PolicyDenied,
            ExactCacheResponseClass::AuthFailure,
            ExactCacheResponseClass::BudgetExceeded,
            ExactCacheResponseClass::RateLimited,
            ExactCacheResponseClass::Cancelled,
            ExactCacheResponseClass::Unknown,
        ] {
            assert_eq!(
                evaluate_exact_cache_response_eligibility(class),
                Err(ExactCacheIneligibilityReason::ResponseNotCacheable)
            );
        }
        assert!(
            evaluate_exact_cache_response_eligibility(ExactCacheResponseClass::Success).is_ok()
        );
    }

    #[test]
    fn ttl_default_and_bounds() {
        assert_eq!(default_exact_cache_ttl_sec(), 60);
        assert_eq!(clamp_exact_cache_ttl_sec(1), Ok(1));
        assert_eq!(clamp_exact_cache_ttl_sec(300), Ok(300));
        assert_eq!(
            clamp_exact_cache_ttl_sec(0),
            Err(ExactCacheIneligibilityReason::TtlOutOfBounds)
        );
        assert_eq!(
            clamp_exact_cache_ttl_sec(301),
            Err(ExactCacheIneligibilityReason::TtlOutOfBounds)
        );
        let mut input = eligible_input();
        input.ttl_sec = 0;
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::TtlOutOfBounds)
        );
    }

    #[test]
    fn canonical_hash_stable_and_changes_with_settings() {
        let h1 = hash_canonical_text("role=user|content=hello");
        let h2 = hash_canonical_text("role=user|content=hello");
        let h3 = hash_canonical_text("role=user|content=hello!");
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);

        let m1 = base_material(&h1);
        let mut m2 = base_material(&h1);
        m2.temperature = Some(0.7);
        let k1 = build_exact_cache_safe_key(&m1);
        let k2 = build_exact_cache_safe_key(&m2);
        assert_ne!(k1.request_hash, k2.request_hash);
        assert_ne!(k1.key, k2.key);

        let mut m3 = base_material(&h1);
        m3.tenant_id = "22222222-2222-4222-8222-222222222222";
        let k3 = build_exact_cache_safe_key(&m3);
        assert_ne!(k1.key, k3.key);
        assert!(!k1.key.contains(&k3.tenant_id) || k1.tenant_id != k3.tenant_id);

        let mut m4 = base_material(&h1);
        m4.model_id = "gpt-4o-mini";
        assert_ne!(
            build_exact_cache_safe_key(&m1).key,
            build_exact_cache_safe_key(&m4).key
        );
    }

    #[test]
    fn safe_key_does_not_embed_raw_prompt_body_or_secrets() {
        let prompt = "SECRET_PROMPT_DO_NOT_LEAK";
        let body = "{\"messages\":[{\"role\":\"user\",\"content\":\"SECRET_PROMPT_DO_NOT_LEAK\"}]}";
        let token = "igk_live_secret_token_value";
        let session = "session_cookie_value_abc";
        let messages_hash = hash_canonical_text(&format!("role=user|content={prompt}"));
        let key = build_exact_cache_safe_key(&base_material(&messages_hash));
        assert!(!safe_key_exposes_forbidden_raw(
            &key,
            &[prompt, body, token, session, "Authorization", "cookie"]
        ));
        assert!(!key.key.contains(prompt));
        assert!(!key.key.contains("igk_"));
        assert!(!key.request_hash.contains(prompt));
    }

    #[test]
    fn rejects_unknown_or_incompatible_provider_capability() {
        let mut input = eligible_input();
        input.api_format = Some("unknown");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnknownCapability)
        );
        input = eligible_input();
        input.cache_capability = Some("unknown");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnknownCapability)
        );
        input = eligible_input();
        input.api_format = Some("anthropic_messages");
        input.cache_capability = Some("supported");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnknownCapability)
        );
        input = eligible_input();
        input.api_format = Some("unsupported");
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::IncompatibleApiFormat)
        );
        input = eligible_input();
        input.normalisation_version = None;
        assert_eq!(
            evaluate_exact_cache_eligibility(&input),
            Err(ExactCacheIneligibilityReason::UnknownCapability)
        );
    }

    #[test]
    fn disabled_policy_returns_disabled_decision() {
        let mut input = eligible_input();
        input.enabled = false;
        let messages_hash = hash_canonical_text("x");
        assert_eq!(
            decide_exact_cache(&input, &base_material(&messages_hash)),
            ExactCacheDecision::Disabled
        );
    }

    #[test]
    fn helper_only_source_has_no_storage_or_route_wiring() {
        let chat_mod = include_str!("mod.rs");
        let responses = include_str!("../responses.rs");
        let embeddings = include_str!("../embeddings.rs");
        assert!(chat_mod.contains("mod exact_cache;"));
        assert!(!chat_mod.contains("decide_exact_cache("));
        assert!(!chat_mod.contains("build_exact_cache_safe_key("));
        assert!(!responses.contains("exact_cache::"));
        assert!(!embeddings.contains("exact_cache::"));
    }

    #[test]
    fn no_cross_tenant_key_collision() {
        let messages_hash = hash_canonical_text("same-request");
        let mut a = base_material(&messages_hash);
        let mut b = base_material(&messages_hash);
        a.tenant_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        b.tenant_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let ka = build_exact_cache_safe_key(&a);
        let kb = build_exact_cache_safe_key(&b);
        assert_ne!(ka.key, kb.key);
        assert!(ka.key.contains(a.tenant_id));
        assert!(kb.key.contains(b.tenant_id));
    }
}
