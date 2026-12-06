use std::sync::Arc;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use ellmgate_web_category_pack::Reason;

use crate::admin::{AdminClient, WebAccessEventKind, WebAccessOutcome};
use crate::error::{ForbiddenReason, GatewayError};
use crate::ids::{TenantId, UserId};
use crate::web::error::WebError;
use crate::web::event_detail::EventDetail;
use crate::web::governance::{emit, event, with_detail};
use crate::web::policy::{WebPolicy, url_hostname};
use ellmgate_gateway_api::web::WebAccessDetail;
use gateway_core::web_denial::WebDenialReason;

pub const MAX_URLS_CHECKED: usize = 256;
pub const MAX_DEPTH: usize = 64;
const TRAILING_PUNCTUATION: [char; 12] =
    [')', ']', '}', '>', ',', '.', ';', ':', '!', '?', '*', '\''];

static URL_PATTERN: Lazy<Option<Regex>> =
    Lazy::new(|| Regex::new(r#"(?i)\b(?:https?|wss?|ftp)://[^\s"'<>`\\]+"#).ok());

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CollectedUrls {
    pub urls: Vec<String>,
    pub too_many: bool,
    pub too_deep: bool,
}

impl CollectedUrls {
    pub fn is_empty(&self) -> bool {
        self.urls.is_empty() && !self.too_many && !self.too_deep
    }
}

fn trim_candidate(raw: &str) -> &str {
    raw.trim_end_matches(TRAILING_PUNCTUATION)
}

fn urls_in_text(text: &str, found: &mut CollectedUrls) {
    let Some(pattern) = URL_PATTERN.as_ref() else {
        return;
    };
    for candidate in pattern.find_iter(text) {
        let url = trim_candidate(candidate.as_str()).to_string();
        if found.urls.contains(&url) {
            continue;
        }
        if found.urls.len() >= MAX_URLS_CHECKED {
            found.too_many = true;
            return;
        }
        found.urls.push(url);
    }
}

fn collect(value: &Value, depth: usize, found: &mut CollectedUrls) {
    if found.too_many || found.too_deep {
        return;
    }
    if depth > MAX_DEPTH {
        found.too_deep = true;
        return;
    }
    match value {
        Value::String(text) => urls_in_text(text, found),
        Value::Array(items) => items
            .iter()
            .for_each(|item| collect(item, depth + 1, found)),
        Value::Object(entries) => entries.iter().for_each(|(key, item)| {
            urls_in_text(key, found);
            collect(item, depth + 1, found);
        }),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

fn nesting_depth_exceeds(arguments: &str, limit: usize) -> bool {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for byte in arguments.bytes() {
        if in_string {
            match byte {
                _ if escaped => escaped = false,
                b'\\' => escaped = true,
                b'"' => in_string = false,
                _ => {}
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'[' | b'{' => {
                depth += 1;
                if depth > limit {
                    return true;
                }
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    false
}

pub fn urls_in_arguments(arguments: &str) -> CollectedUrls {
    let mut found = CollectedUrls::default();
    if nesting_depth_exceeds(arguments, MAX_DEPTH) {
        found.too_deep = true;
        return found;
    }
    match serde_json::from_str::<Value>(arguments) {
        Ok(value) => collect(&value, 0, &mut found),
        Err(_) => urls_in_text(arguments, &mut found),
    }
    found
}

fn plausible_host(host: &str) -> bool {
    if host.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    !host.is_empty()
        && host.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '.' | '_')
        })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Violation {
    Listed(String, Reason),
    TooManyUrls,
    TooDeep,
    Unparseable,
}

impl Violation {
    pub fn host(&self) -> Option<&str> {
        match self {
            Self::Listed(host, _) => Some(host),
            Self::TooManyUrls | Self::TooDeep | Self::Unparseable => None,
        }
    }

    pub fn detail(&self) -> EventDetail {
        match self {
            Self::Listed(_, reason) => EventDetail::from_reason(reason),
            Self::TooManyUrls => EventDetail::of(WebAccessDetail::TooManyUrls),
            Self::TooDeep => EventDetail::of(WebAccessDetail::ArgumentsTooDeep),
            Self::Unparseable => EventDetail::of(WebAccessDetail::UnparseableUrl),
        }
    }

    pub fn refusal(&self) -> WebError {
        match self {
            Self::Listed(host, reason) => WebError::denied_for(host, reason),
            Self::TooManyUrls => WebError::unverifiable(
                WebDenialReason::TooManyUrls,
                u64::try_from(MAX_URLS_CHECKED).ok(),
                WebAccessDetail::TooManyUrls,
            ),
            Self::TooDeep => WebError::unverifiable(
                WebDenialReason::ArgumentsTooDeep,
                u64::try_from(MAX_DEPTH).ok(),
                WebAccessDetail::ArgumentsTooDeep,
            ),
            Self::Unparseable => WebError::unverifiable(
                WebDenialReason::UnparseableUrl,
                None,
                WebAccessDetail::UnparseableUrl,
            ),
        }
    }
}

fn host_violation(host: String, reason: Reason) -> Violation {
    Violation::Listed(host, reason)
}

pub fn violations(policy: &WebPolicy, collected: &CollectedUrls) -> Vec<Violation> {
    if !policy.enabled {
        return Vec::new();
    }
    let mut found: Vec<Violation> = Vec::new();
    if collected.too_deep {
        found.push(Violation::TooDeep);
    }
    if collected.too_many {
        found.push(Violation::TooManyUrls);
    }
    for url in &collected.urls {
        let violation = match url_hostname(url).filter(|host| plausible_host(host)) {
            Some(host) => match policy.denial(&host) {
                Some(reason) => host_violation(host, reason),
                None => continue,
            },
            None => Violation::Unparseable,
        };
        if !found.contains(&violation) {
            found.push(violation);
        }
    }
    found
}

pub fn blocked_hosts(policy: &WebPolicy, urls: &[String]) -> Vec<String> {
    let collected = CollectedUrls {
        urls: urls.to_vec(),
        ..CollectedUrls::default()
    };
    violations(policy, &collected)
        .iter()
        .filter_map(|violation| violation.host().map(str::to_string))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArgumentDecision {
    Allowed,
    Refused(Violation),
    Observed(Vec<Violation>),
}

pub fn decide(policy: &WebPolicy, collected: &CollectedUrls) -> ArgumentDecision {
    let found = violations(policy, collected);
    match found.first() {
        None => ArgumentDecision::Allowed,
        Some(_) if policy.is_observing() => ArgumentDecision::Observed(found),
        Some(first) => ArgumentDecision::Refused(first.clone()),
    }
}

pub async fn guard_tool_arguments(
    admin: &Arc<dyn AdminClient>,
    tenant: TenantId,
    user: UserId,
    arguments: &str,
) -> Result<(), WebError> {
    let collected = urls_in_arguments(arguments);
    if collected.is_empty() {
        return Ok(());
    }
    let policy = crate::web::service()
        .policy_for(admin.as_ref(), tenant)
        .await?;
    let user_subject = user.to_string();
    match decide(&policy, &collected) {
        ArgumentDecision::Allowed => Ok(()),
        ArgumentDecision::Refused(violation) => {
            emit(admin, tenant, mcp_event(&user_subject, &violation, false));
            Err(violation.refusal())
        }
        ArgumentDecision::Observed(found) => {
            for violation in &found {
                emit(admin, tenant, mcp_event(&user_subject, violation, true));
            }
            Ok(())
        }
    }
}

pub fn refusal_outcome(error: &WebError) -> &'static str {
    if error.code() == crate::web::error::WEB_ACCESS_DENIED {
        "web_access_denied"
    } else {
        "policy_unavailable"
    }
}

pub fn refusal_error(error: &WebError) -> GatewayError {
    match error.denial() {
        Some(denial) if error.code() == crate::web::error::WEB_ACCESS_DENIED => {
            GatewayError::Forbidden(ForbiddenReason::WebAccessDenied(denial.clone()))
        }
        _ => GatewayError::AdminConsoleUnavailable,
    }
}

pub fn mcp_event(
    user_subject: &str,
    violation: &Violation,
    observed: bool,
) -> crate::admin::WebAccessEvent {
    let outcome = if observed {
        WebAccessOutcome::WouldBlock
    } else {
        WebAccessOutcome::Blocked
    };
    with_detail(
        crate::admin::WebAccessEvent {
            host: violation.host().map(str::to_string),
            ..event(user_subject, WebAccessEventKind::Mcp, outcome)
        },
        violation.detail(),
    )
}

#[cfg(test)]
#[path = "tool_args_tests.rs"]
mod tests;
