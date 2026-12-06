use std::sync::Arc;

use crate::admin::{
    AdminClient, WebAccessEvent, WebAccessEventKind, WebAccessOutcome, WebAccessPolicy,
};
use crate::auth_context::AuthContext;
use crate::ids::TenantId;
use crate::web::error::{
    INVALID_REQUEST, WEB_ACCESS_DENIED, WEB_FETCH_FAILED, WEB_INTERNAL_ERROR, WEB_PRIVATE_ADDRESS,
    WEB_RATE_LIMITED, WEB_SEARCH_UNAVAILABLE, WebError,
};
use crate::web::event_detail::EventDetail;
use crate::web::policy::{ObservedDenial, url_hostname};
use crate::web::service::WebCaller;
use crate::web::text::truncate_chars;
use ellmgate_gateway_api::web::{WebAccessDetail, WebFetchResponse, WebSearchResponse};

pub const MAX_RECORDED_QUERY_CHARS: usize = 500;

pub fn occurred_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn event(
    user_subject: &str,
    kind: WebAccessEventKind,
    outcome: WebAccessOutcome,
) -> WebAccessEvent {
    WebAccessEvent {
        occurred_at: occurred_now(),
        user_subject: user_subject.to_string(),
        kind,
        outcome,
        host: None,
        query: None,
        category: None,
        result_count: None,
        withheld_count: None,
        detail: None,
        category_id: None,
        client_reported: false,
    }
}

pub fn with_detail(event: WebAccessEvent, detail: EventDetail) -> WebAccessEvent {
    WebAccessEvent {
        detail: Some(detail.detail),
        category_id: detail.category_id,
        ..event
    }
}

pub fn recorded_query(policy: Option<&WebAccessPolicy>, scanned_query: &str) -> Option<String> {
    let policy = policy?;
    if !policy.record_search_terms {
        return None;
    }
    let trimmed = scanned_query.trim();
    (!trimmed.is_empty()).then(|| truncate_chars(trimmed, MAX_RECORDED_QUERY_CHARS))
}

pub fn classify_failure(error: &WebError) -> (WebAccessOutcome, EventDetail) {
    let (outcome, detail) = match error.code() {
        WEB_ACCESS_DENIED => {
            return (
                WebAccessOutcome::Blocked,
                error
                    .detail()
                    .cloned()
                    .unwrap_or(EventDetail::of(WebAccessDetail::Policy)),
            );
        }
        WEB_PRIVATE_ADDRESS => (WebAccessOutcome::Blocked, WebAccessDetail::PrivateAddress),
        WEB_FETCH_FAILED => (WebAccessOutcome::Error, WebAccessDetail::FetchFailed),
        WEB_SEARCH_UNAVAILABLE => (WebAccessOutcome::Error, WebAccessDetail::IndexUnavailable),
        WEB_RATE_LIMITED => (WebAccessOutcome::Error, WebAccessDetail::RateLimited),
        WEB_INTERNAL_ERROR => (WebAccessOutcome::Error, WebAccessDetail::InternalError),
        _ => (WebAccessOutcome::Error, WebAccessDetail::InvalidRequest),
    };
    (outcome, EventDetail::of(detail))
}

pub fn saturating_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

pub struct SearchAudit<'a> {
    pub user_subject: &'a str,
    pub policy: Option<&'a WebAccessPolicy>,
    pub category: &'a str,
    pub scanned_query: &'a str,
    pub would_withhold: usize,
}

pub fn search_event(
    audit: &SearchAudit<'_>,
    outcome: &Result<WebSearchResponse, WebError>,
) -> WebAccessEvent {
    let base = WebAccessEvent {
        category: Some(audit.category.to_string()),
        query: recorded_query(audit.policy, audit.scanned_query),
        ..event(
            audit.user_subject,
            WebAccessEventKind::Search,
            WebAccessOutcome::Allowed,
        )
    };
    match outcome {
        Ok(response) => {
            let observing = audit.policy.is_some_and(WebAccessPolicy::is_observing);
            let withheld = if observing {
                audit.would_withhold
            } else {
                response.withheld
            };
            let recorded = WebAccessEvent {
                result_count: Some(saturating_u32(response.results.len())),
                withheld_count: Some(saturating_u32(withheld)),
                ..base
            };
            if observing && audit.would_withhold > 0 {
                return with_detail(
                    WebAccessEvent {
                        outcome: WebAccessOutcome::WouldBlock,
                        ..recorded
                    },
                    EventDetail::of(WebAccessDetail::ObserveMode),
                );
            }
            recorded
        }
        Err(error) => {
            let (outcome, detail) = classify_failure(error);
            with_detail(WebAccessEvent { outcome, ..base }, detail)
        }
    }
}

pub fn refused_search_event(
    user_subject: &str,
    category: &str,
    detail: WebAccessDetail,
    outcome: WebAccessOutcome,
) -> WebAccessEvent {
    with_detail(
        WebAccessEvent {
            category: Some(category.to_string()),
            ..event(user_subject, WebAccessEventKind::Search, outcome)
        },
        EventDetail::of(detail),
    )
}

pub fn refused_fetch_event(
    user_subject: &str,
    detail: WebAccessDetail,
    outcome: WebAccessOutcome,
) -> WebAccessEvent {
    with_detail(
        event(user_subject, WebAccessEventKind::Fetch, outcome),
        EventDetail::of(detail),
    )
}

pub fn dlp_refusal_outcome(error: &WebError) -> WebAccessOutcome {
    if error.code() == INVALID_REQUEST {
        WebAccessOutcome::Blocked
    } else {
        WebAccessOutcome::Error
    }
}

fn would_block_fetch(user_subject: &str, denied: &ObservedDenial) -> WebAccessEvent {
    with_detail(
        WebAccessEvent {
            host: Some(denied.host.clone()),
            ..event(
                user_subject,
                WebAccessEventKind::Fetch,
                WebAccessOutcome::WouldBlock,
            )
        },
        denied.detail.clone(),
    )
}

pub fn fetch_events(
    user_subject: &str,
    requested_host: Option<&str>,
    outcome: &Result<WebFetchResponse, WebError>,
    observed_denials: &[ObservedDenial],
) -> Vec<WebAccessEvent> {
    let recorded = fetch_event(user_subject, requested_host, outcome, observed_denials);
    match (outcome, observed_denials.first()) {
        (Err(_), Some(denied)) => vec![would_block_fetch(user_subject, denied), recorded],
        _ => vec![recorded],
    }
}

pub fn fetch_event(
    user_subject: &str,
    requested_host: Option<&str>,
    outcome: &Result<WebFetchResponse, WebError>,
    observed_denials: &[ObservedDenial],
) -> WebAccessEvent {
    match outcome {
        Ok(response) => match observed_denials.first() {
            Some(denied) => would_block_fetch(user_subject, denied),
            None => WebAccessEvent {
                host: url_hostname(&response.url),
                ..event(
                    user_subject,
                    WebAccessEventKind::Fetch,
                    WebAccessOutcome::Allowed,
                )
            },
        },
        Err(error) => {
            let (outcome, detail) = classify_failure(error);
            let host = error
                .host()
                .map(str::to_string)
                .or_else(|| requested_host.map(str::to_string));
            with_detail(
                WebAccessEvent {
                    host,
                    ..event(user_subject, WebAccessEventKind::Fetch, outcome)
                },
                detail,
            )
        }
    }
}

pub fn contains_secret(text: &str) -> bool {
    if ellmgate_platform_log::redaction::contains_secret(text) {
        return true;
    }
    match urlencoding::decode(text) {
        Ok(decoded) if decoded != text => {
            ellmgate_platform_log::redaction::contains_secret(&decoded)
        }
        _ => false,
    }
}

pub fn refuse_secret_query(query: &str) -> Result<(), WebError> {
    if contains_secret(query) {
        return Err(WebError::invalid(
            "query",
            "The search query contains a credential or secret, so it was not sent to the search index. Remove it and search again.",
        ));
    }
    Ok(())
}

pub fn refuse_secret_url(url: &str) -> Result<(), WebError> {
    if contains_secret(url) {
        return Err(WebError::invalid(
            "url",
            "The URL contains a credential or secret, so it was not fetched. Remove it and try again.",
        ));
    }
    Ok(())
}

pub fn emit(admin: &Arc<dyn AdminClient>, tenant: TenantId, event: WebAccessEvent) {
    crate::web::events::record(admin, tenant, event);
}

pub fn audit(caller: &WebCaller<'_>, event: WebAccessEvent) {
    emit(caller.admin, caller.authed.tenant(), event);
}

pub fn subject(authed: &AuthContext) -> String {
    authed.user().to_string()
}

#[cfg(test)]
#[path = "governance_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "observe_tests.rs"]
mod observe_tests;

#[cfg(test)]
#[path = "event_details_tests.rs"]
mod event_details_tests;
