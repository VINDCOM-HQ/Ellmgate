use crate::admin::WebAccessEvent;
use crate::web::error::WebError;

pub const MAX_HOST_CHARS: usize = 253;
const MAX_LABEL_CHARS: usize = 63;

fn host_character_allowed(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '-' | '.' | '_')
}

fn label_is_well_formed(label: &str) -> bool {
    (1..=MAX_LABEL_CHARS).contains(&label.len())
}

fn url_character(character: char) -> bool {
    character.is_control()
        || character.is_whitespace()
        || matches!(character, ':' | '/' | '\\' | '@' | '?' | '#' | '[' | ']')
}

fn bare_ipv6(candidate: &str) -> Option<String> {
    let inner = candidate
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(candidate);
    inner
        .parse::<std::net::Ipv6Addr>()
        .ok()
        .map(|address| address.to_string())
}

pub fn recordable_host(raw: &str) -> Option<String> {
    let lowered = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if let Some(address) = bare_ipv6(&lowered) {
        return Some(address);
    }
    let well_formed = lowered.chars().all(host_character_allowed)
        && (1..=MAX_HOST_CHARS).contains(&lowered.len())
        && lowered.split('.').all(label_is_well_formed);
    well_formed.then_some(lowered)
}

pub fn is_url_shaped(raw: &str) -> bool {
    let trimmed = raw.trim();
    bare_ipv6(&trimmed.to_ascii_lowercase()).is_none() && trimmed.chars().any(url_character)
}

pub fn reported_host(raw: &str) -> Result<Option<String>, WebError> {
    if raw.trim().is_empty() {
        return Err(WebError::invalid(
            "events.host",
            "Each event host must not be empty.",
        ));
    }
    if is_url_shaped(raw) {
        return Err(WebError::invalid(
            "events.host",
            "Each event host must be a bare hostname or IP address, never a URL.",
        ));
    }
    Ok(recordable_host(raw))
}

pub fn with_recordable_host(event: WebAccessEvent) -> WebAccessEvent {
    WebAccessEvent {
        host: event.host.as_deref().and_then(recordable_host),
        ..event
    }
}

#[cfg(test)]
#[path = "event_host_tests.rs"]
mod tests;
