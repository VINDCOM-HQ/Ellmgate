use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ellmgate_gateway_api::client_events::ClientEventsAccepted;

use crate::auth::AuthedUser;
use crate::client_events::{
    CLIENT_EVENTS_PER_USER_PER_MINUTE, CLIENT_EVENTS_REQUEST_OPERATION,
    CLIENT_EVENTS_REQUESTS_PER_MINUTE, CLIENT_EVENTS_UNIT_OPERATION, ClientEventsRejection,
    log_client_event, parse_client_events,
};
use crate::error::GatewayError;
use crate::ratelimit::RateLimiter;
use crate::routes::house_reply::data;

enum Refusal {
    Limited(GatewayError),
    Rejected(ClientEventsRejection),
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        match self {
            Self::Limited(error) => error.into_response(),
            Self::Rejected(rejection) => rejection.into_response(),
        }
    }
}

async fn accept(
    authed: &AuthedUser,
    rate_limiter: &RateLimiter,
    body: &[u8],
) -> Result<usize, Refusal> {
    let principal = authed.user().to_string();
    rate_limiter
        .check_web_operation(
            authed.tenant(),
            &principal,
            CLIENT_EVENTS_REQUEST_OPERATION,
            CLIENT_EVENTS_REQUESTS_PER_MINUTE,
        )
        .await
        .map_err(Refusal::Limited)?;
    let events = parse_client_events(
        body,
        crate::clock::now(),
        crate::extensions::current().client_event_routes,
    )
    .map_err(Refusal::Rejected)?;
    rate_limiter
        .check_web_units(
            authed.tenant(),
            &principal,
            CLIENT_EVENTS_UNIT_OPERATION,
            u32::try_from(events.len()).unwrap_or(u32::MAX),
            CLIENT_EVENTS_PER_USER_PER_MINUTE,
        )
        .await
        .map_err(Refusal::Limited)?;
    for event in &events {
        log_client_event(authed.tenant(), authed.user(), event);
    }
    Ok(events.len())
}

pub async fn post_events(
    authed: AuthedUser,
    State(rate_limiter): State<RateLimiter>,
    body: Bytes,
) -> Response {
    match accept(&authed, &rate_limiter, &body).await {
        Ok(accepted) => (
            StatusCode::ACCEPTED,
            data(ClientEventsAccepted { accepted }),
        )
            .into_response(),
        Err(refusal) => refusal.into_response(),
    }
}
