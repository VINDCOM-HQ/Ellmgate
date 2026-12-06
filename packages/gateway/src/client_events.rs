use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, TimeDelta, Utc};
use ellmgate_gateway_api::client_events::{
    COMMUNITY_CLIENT_EVENT_ROUTES, ClientEvent, ClientEventRoute, ClientEventsRequest,
    MAX_CLIENT_EVENTS, MAX_CLIENT_EVENTS_BODY_BYTES,
};

use crate::error::{BadRequestInfo, GatewayError};
use crate::ids::{TenantId, UserId};

pub const CLIENT_EVENTS_REQUEST_OPERATION: &str = "client-events";
pub const CLIENT_EVENTS_UNIT_OPERATION: &str = "client-event-units";
pub const CLIENT_EVENTS_REQUESTS_PER_MINUTE: u32 = 12;
pub const CLIENT_EVENTS_PER_USER_PER_MINUTE: u32 = 60;
pub const MAX_ERROR_CODE_CHARS: usize = 64;
pub const MAX_CLIENT_VERSION_CHARS: usize = 64;
pub const MAX_EVENT_AGE: TimeDelta = TimeDelta::hours(24);
pub const MAX_EVENT_LEAD: TimeDelta = TimeDelta::minutes(5);

const SCHEMA_MESSAGE: &str =
    "The body must be {\"events\": [ClientEvent]} with only the fields the contract names.";

#[derive(Debug)]
pub enum ClientEventsRejection {
    TooLarge,
    Invalid(BadRequestInfo),
}

impl IntoResponse for ClientEventsRejection {
    fn into_response(self) -> Response {
        match self {
            Self::TooLarge => {
                gateway_core::error_house::generic_house_response(StatusCode::PAYLOAD_TOO_LARGE)
            }
            Self::Invalid(info) => GatewayError::BadRequest(info).into_response(),
        }
    }
}

fn invalid(param: String, detail: &str) -> ClientEventsRejection {
    ClientEventsRejection::Invalid(BadRequestInfo::with_param(detail, param))
}

#[must_use]
pub fn valid_error_code(code: &str) -> bool {
    (1..=MAX_ERROR_CODE_CHARS).contains(&code.len())
        && code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
}

#[must_use]
pub fn valid_client_version(version: &str) -> bool {
    (1..=MAX_CLIENT_VERSION_CHARS).contains(&version.len())
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'+' | b'-'))
}

#[must_use]
pub fn route_allowed(route: &ClientEventRoute, edition_routes: &[&str]) -> bool {
    let template = route.as_str();
    route.is_other()
        || COMMUNITY_CLIENT_EVENT_ROUTES.contains(&template)
        || edition_routes.contains(&template)
}

#[must_use]
pub fn within_clock_skew(occurred_at: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    occurred_at >= now - MAX_EVENT_AGE && occurred_at <= now + MAX_EVENT_LEAD
}

fn check_event(
    index: usize,
    event: &ClientEvent,
    now: DateTime<Utc>,
) -> Result<(), ClientEventsRejection> {
    if event
        .error_code
        .as_deref()
        .is_some_and(|code| !valid_error_code(code))
    {
        return Err(invalid(
            format!("events.{index}.errorCode"),
            "An errorCode is 1 to 64 lowercase letters or underscores.",
        ));
    }
    if !valid_client_version(&event.client_version) {
        return Err(invalid(
            format!("events.{index}.clientVersion"),
            "A clientVersion is 1 to 64 letters, digits, dots, plus or minus signs.",
        ));
    }
    if !within_clock_skew(event.occurred_at, now) {
        return Err(invalid(
            format!("events.{index}.occurredAt"),
            "An occurredAt is within the last 24 hours and at most 5 minutes ahead.",
        ));
    }
    Ok(())
}

pub fn parse_client_events(
    body: &[u8],
    now: DateTime<Utc>,
    edition_routes: &[&str],
) -> Result<Vec<ClientEvent>, ClientEventsRejection> {
    if body.len() > MAX_CLIENT_EVENTS_BODY_BYTES {
        return Err(ClientEventsRejection::TooLarge);
    }
    let request: ClientEventsRequest =
        serde_json::from_slice(body).map_err(|_| invalid(String::new(), SCHEMA_MESSAGE))?;
    if !request
        .events
        .iter()
        .all(|event| route_allowed(&event.route, edition_routes))
    {
        return Err(invalid(String::new(), SCHEMA_MESSAGE));
    }
    if request.events.is_empty() || request.events.len() > MAX_CLIENT_EVENTS {
        return Err(invalid(
            String::from("events"),
            "Send between 1 and 20 events per request.",
        ));
    }
    for (index, event) in request.events.iter().enumerate() {
        check_event(index, event, now)?;
    }
    Ok(request.events)
}

pub fn log_client_event(tenant: TenantId, user: UserId, event: &ClientEvent) {
    let request_id = event.request_id.map(|id| id.hyphenated().to_string());
    tracing::warn!(
        target: "ellmgate_gateway::client_events",
        event = "client_event",
        tenant = %tenant,
        user = %user,
        code = event.code.as_str(),
        route = event.route.as_str(),
        request_id = request_id.as_deref(),
        error_code = event.error_code.as_deref(),
        client_version = event.client_version.as_str(),
        occurred_at = %event.occurred_at.to_rfc3339(),
        "a client reported a diagnostic event"
    );
}

#[cfg(test)]
#[path = "client_events_tests.rs"]
mod tests;
