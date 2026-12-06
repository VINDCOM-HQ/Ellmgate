use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::common::Instant;

pub const MAX_CLIENT_EVENTS: usize = 20;
pub const MAX_CLIENT_EVENTS_BODY_BYTES: usize = 8 * 1024;
pub const CLIENT_EVENT_ERROR_CODE_PATTERN: &str = "^[a-z_]{1,64}$";
pub const CLIENT_VERSION_PATTERN: &str = "^[A-Za-z0-9.+-]{1,64}$";
pub const MAX_CLIENT_EVENT_ROUTE_CHARS: usize = 64;
pub const CLIENT_EVENT_ROUTE_PATTERN: &str =
    "^(?:other|/|(?:/(?:[a-z]+(?:-[a-z]+)*|:[a-z][A-Za-z]*))+)$";
pub const COMMUNITY_CLIENT_EVENT_ROUTES: &[&str] =
    &["/", "/login", "/auth/callback", "/shared/:id"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ClientEventCode {
    SignInFailedClient,
    GatewayUnreachable,
    ProviderRefused,
    BoundaryError,
    BootstrapFailed,
    FetchFailed,
}

impl ClientEventCode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SignInFailedClient => "sign_in_failed_client",
            Self::GatewayUnreachable => "gateway_unreachable",
            Self::ProviderRefused => "provider_refused",
            Self::BoundaryError => "boundary_error",
            Self::BootstrapFailed => "bootstrap_failed",
            Self::FetchFailed => "fetch_failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct ClientEventRoute(String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotARouteTemplate;

impl std::fmt::Display for NotARouteTemplate {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a client event route is a route template or \"other\"")
    }
}

impl std::error::Error for NotARouteTemplate {}

fn is_literal_segment(segment: &str) -> bool {
    segment
        .split('-')
        .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_lowercase()))
}

fn is_parameter_segment(segment: &str) -> bool {
    segment.strip_prefix(':').is_some_and(|name| {
        let mut bytes = name.bytes();
        bytes.next().is_some_and(|byte| byte.is_ascii_lowercase())
            && bytes.all(|byte| byte.is_ascii_alphabetic())
    })
}

#[must_use]
pub fn is_route_template(candidate: &str) -> bool {
    if candidate.len() > MAX_CLIENT_EVENT_ROUTE_CHARS {
        return false;
    }
    if candidate == ClientEventRoute::OTHER || candidate == ClientEventRoute::HOME {
        return true;
    }
    candidate.strip_prefix('/').is_some_and(|rest| {
        rest.split('/')
            .all(|segment| is_literal_segment(segment) || is_parameter_segment(segment))
    })
}

impl ClientEventRoute {
    pub const HOME: &'static str = "/";
    pub const OTHER: &'static str = "other";

    pub fn parse(candidate: &str) -> Result<Self, NotARouteTemplate> {
        Self::try_from(candidate.to_owned())
    }

    #[must_use]
    pub fn other() -> Self {
        Self(Self::OTHER.to_owned())
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    #[must_use]
    pub fn is_other(&self) -> bool {
        self.0 == Self::OTHER
    }
}

impl TryFrom<String> for ClientEventRoute {
    type Error = NotARouteTemplate;

    fn try_from(candidate: String) -> Result<Self, Self::Error> {
        if is_route_template(&candidate) {
            Ok(Self(candidate))
        } else {
            Err(NotARouteTemplate)
        }
    }
}

#[cfg(feature = "schema")]
impl schemars::JsonSchema for ClientEventRoute {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        std::borrow::Cow::Borrowed("ClientEventRoute")
    }

    fn json_schema(_generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({
            "type": "string",
            "maxLength": MAX_CLIENT_EVENT_ROUTE_CHARS,
            "pattern": CLIENT_EVENT_ROUTE_PATTERN,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientEvent {
    pub code: ClientEventCode,
    pub route: ClientEventRoute,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "schema", schemars(regex(pattern = "^[a-z_]{1,64}$")))]
    pub error_code: Option<String>,
    #[cfg_attr(
        feature = "schema",
        schemars(regex(pattern = "^[A-Za-z0-9.+-]{1,64}$"))
    )]
    pub client_version: String,
    pub occurred_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientEventsRequest {
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 20)))]
    pub events: Vec<ClientEvent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ClientEventsAccepted {
    pub accepted: usize,
}
