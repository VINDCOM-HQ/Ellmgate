#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutputLimit {
    MaxTokens,
    MaxCompletionTokens,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenAiEndpoint {
    pub default_api_root: Option<&'static str>,
    pub vendor_suffixes: &'static [&'static str],
    pub output_limit: OutputLimit,
    pub reasoning_history_field: Option<&'static str>,
}

impl OpenAiEndpoint {
    const fn hosted(api_root: &'static str, vendor_suffixes: &'static [&'static str]) -> Self {
        Self {
            default_api_root: Some(api_root),
            vendor_suffixes,
            reasoning_history_field: None,
            output_limit: OutputLimit::MaxTokens,
        }
    }

    const fn official(api_root: &'static str, vendor_suffixes: &'static [&'static str]) -> Self {
        Self {
            default_api_root: Some(api_root),
            vendor_suffixes,
            reasoning_history_field: None,
            output_limit: OutputLimit::MaxCompletionTokens,
        }
    }

    const fn with_reasoning_history(mut self, field: &'static str) -> Self {
        self.reasoning_history_field = Some(field);
        self
    }

    const fn operator_hosted() -> Self {
        Self {
            default_api_root: None,
            vendor_suffixes: &[],
            reasoning_history_field: None,
            output_limit: OutputLimit::MaxTokens,
        }
    }
}

pub const OPENAI: OpenAiEndpoint =
    OpenAiEndpoint::official("https://api.openai.com/v1", &[".openai.com"]);

pub(super) const OLLAMA: OpenAiEndpoint =
    OpenAiEndpoint::operator_hosted().with_reasoning_history("reasoning");

pub const OPENAI_FAMILY_ENDPOINTS: [(&str, OpenAiEndpoint); 14] = [
    ("openai", OPENAI),
    (
        "openai-compatible",
        OpenAiEndpoint::operator_hosted().with_reasoning_history("reasoning_content"),
    ),
    ("ollama", OLLAMA),
    (
        "groq",
        OpenAiEndpoint::hosted("https://api.groq.com/openai/v1", &[".groq.com"]),
    ),
    (
        "cerebras",
        OpenAiEndpoint::hosted("https://api.cerebras.ai/v1", &[".cerebras.ai"]),
    ),
    (
        "deepinfra",
        OpenAiEndpoint::hosted("https://api.deepinfra.com/v1/openai", &[".deepinfra.com"]),
    ),
    (
        "mistral",
        OpenAiEndpoint::hosted("https://api.mistral.ai/v1", &[".mistral.ai"]),
    ),
    (
        "perplexity",
        OpenAiEndpoint::hosted("https://api.perplexity.ai", &[".perplexity.ai"]),
    ),
    (
        "togetherai",
        OpenAiEndpoint::hosted(
            "https://api.together.xyz/v1",
            &[".together.xyz", ".together.ai"],
        ),
    ),
    (
        "openrouter",
        OpenAiEndpoint::hosted("https://openrouter.ai/api/v1", &[".openrouter.ai"]),
    ),
    (
        "deepseek",
        OpenAiEndpoint::hosted("https://api.deepseek.com/v1", &[".deepseek.com"])
            .with_reasoning_history("reasoning_content"),
    ),
    (
        "vercel",
        OpenAiEndpoint::hosted(
            "https://ai-gateway.vercel.sh/v1",
            &[".ai-gateway.vercel.sh"],
        ),
    ),
    (
        "xai",
        OpenAiEndpoint::hosted("https://api.x.ai/v1", &[".x.ai"]),
    ),
    (
        "fireworks-ai",
        OpenAiEndpoint::hosted("https://api.fireworks.ai/inference/v1", &[".fireworks.ai"]),
    ),
];

pub fn api_root(operator_base_url: Option<&str>, endpoint: &OpenAiEndpoint) -> Option<String> {
    match operator_base_url
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
    {
        Some(raw) => Some(normalise_operator_root(raw)),
        None => endpoint.default_api_root.map(str::to_string),
    }
}

fn normalise_operator_root(raw: &str) -> String {
    let trimmed = raw.trim_end_matches('/');
    let has_path = url::Url::parse(trimmed)
        .map(|parsed| !matches!(parsed.path(), "" | "/"))
        .unwrap_or(true);
    if has_path {
        trimmed.to_string()
    } else {
        format!("{trimmed}/v1")
    }
}

#[cfg(test)]
#[path = "openai_endpoints_tests.rs"]
mod tests;
