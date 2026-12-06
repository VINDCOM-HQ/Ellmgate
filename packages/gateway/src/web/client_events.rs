use ellmgate_gateway_api::web::{
    WebAccessDetail, WebClientEventKind, WebClientEventOutcome, WebClientEventsRequest,
    WebEgressDetail,
};

use crate::admin::{WebAccessEvent, WebAccessEventKind, WebAccessOutcome};
use crate::web::error::WebError;
use crate::web::event_detail::EventDetail;
use crate::web::event_host::reported_host;
use crate::web::governance::{event, with_detail};

pub const WEB_EVENTS_OPERATION: &str = "events";
pub const WEB_EVENTS_BUDGET_PER_MINUTE: u32 = 60;
pub const WEB_EVENTS_TENANT_BUDGET_PER_MINUTE: u32 = 600;
pub const WEB_EVENTS_TENANT_OPERATION: &str = "events-tenant";
pub const WEB_EVENTS_TENANT_PRINCIPAL: &str = "all";
pub const MAX_CLIENT_EVENTS: usize = 20;
pub const MAX_CLIENT_EVENTS_BODY_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientEvent {
    pub outcome: WebAccessOutcome,
    pub host: Option<String>,
    pub detail: Option<EventDetail>,
}

impl ClientEvent {
    pub fn to_event(&self, user_subject: &str) -> WebAccessEvent {
        let base = WebAccessEvent {
            host: self.host.clone(),
            client_reported: true,
            ..event(user_subject, WebAccessEventKind::ShellEgress, self.outcome)
        };
        match &self.detail {
            Some(detail) => with_detail(base, detail.clone()),
            None => base,
        }
    }
}

const MAX_CATEGORY_ID_CHARS: usize = 40;

fn valid_category_id(id: &str) -> bool {
    (1..=MAX_CATEGORY_ID_CHARS).contains(&id.len())
        && id.chars().all(|c| c.is_ascii_lowercase() || c == '-')
}

pub fn reported_detail(
    detail: Option<WebEgressDetail>,
    category_id: Option<&str>,
) -> Result<Option<EventDetail>, WebError> {
    match (detail, category_id) {
        (None, None) => Ok(None),
        (Some(WebEgressDetail::Category), Some(id)) if valid_category_id(id) => {
            Ok(Some(EventDetail {
                detail: WebAccessDetail::Category,
                category_id: Some(id.to_string()),
            }))
        }
        (Some(WebEgressDetail::Category), _) => Err(WebError::invalid(
            "events.categoryId",
            "A category event must carry a categoryId of 1 to 40 lowercase letters or hyphens.",
        )),
        (Some(detail), None) => Ok(Some(EventDetail::of(detail.into()))),
        (_, Some(_)) => Err(WebError::invalid(
            "events.categoryId",
            "Only a category event carries a categoryId.",
        )),
    }
}

pub fn parse_client_events(body: &[u8]) -> Result<Vec<ClientEvent>, WebError> {
    if body.len() > MAX_CLIENT_EVENTS_BODY_BYTES {
        return Err(WebError::invalid(
            "",
            "The events request body is too large.",
        ));
    }
    let wire: WebClientEventsRequest = serde_json::from_slice(body).map_err(|_| {
        WebError::invalid(
            "",
            "The events request must be JSON: {\"events\": [{\"kind\": \"shell_egress\", \"outcome\": \"blocked\" or \"would_block\", \"host\": string, \"detail\"?: string, \"categoryId\"?: string}]}.",
        )
    })?;
    if wire.events.is_empty() || wire.events.len() > MAX_CLIENT_EVENTS {
        return Err(WebError::invalid(
            "events",
            format!("Send between 1 and {MAX_CLIENT_EVENTS} events per request."),
        ));
    }
    wire.events
        .into_iter()
        .map(|entry| {
            let WebClientEventKind::ShellEgress = entry.kind;
            let outcome = match entry.outcome {
                WebClientEventOutcome::Blocked => WebAccessOutcome::Blocked,
                WebClientEventOutcome::WouldBlock => WebAccessOutcome::WouldBlock,
            };
            Ok(ClientEvent {
                outcome,
                host: reported_host(&entry.host)?,
                detail: reported_detail(entry.detail, entry.category_id.as_deref())?,
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "client_events_tests.rs"]
mod tests;
