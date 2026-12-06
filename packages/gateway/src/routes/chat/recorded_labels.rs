use crate::providers::ProviderRegistry;

pub(crate) const UNRECORDABLE_LABEL: &str = "unknown";
pub(crate) const MAX_RECORDED_PROVIDER_CHARS: usize = 128;
pub(crate) const MAX_RECORDED_MODEL_CHARS: usize = 255;

const FORMULA_TRIGGER_PREFIXES: [char; 4] = ['=', '+', '-', '@'];

fn is_identifier_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '@' | '-')
}

fn is_recordable(value: &str, max_chars: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_chars
        && value.chars().all(is_identifier_char)
        && !value.starts_with(&FORMULA_TRIGGER_PREFIXES[..])
}

fn recorded_or_unknown(value: &str, max_chars: usize) -> String {
    if is_recordable(value, max_chars) {
        value.to_string()
    } else {
        UNRECORDABLE_LABEL.to_string()
    }
}

pub(crate) fn recorded_model_label(value: &str) -> String {
    recorded_or_unknown(value, MAX_RECORDED_MODEL_CHARS)
}

pub(crate) fn recorded_provider_label(value: &str) -> String {
    recorded_or_unknown(value, MAX_RECORDED_PROVIDER_CHARS)
}

pub(crate) fn configured_provider_label(
    value: Option<&str>,
    providers: &ProviderRegistry,
) -> String {
    value
        .filter(|candidate| providers.get(candidate).is_some())
        .map(recorded_provider_label)
        .unwrap_or_else(|| UNRECORDABLE_LABEL.to_string())
}

#[cfg(test)]
#[path = "recorded_labels_tests.rs"]
mod tests;
