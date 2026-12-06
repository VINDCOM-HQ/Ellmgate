#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventPostFailure {
    InvalidBatch,
    NotAuthorised,
    EndpointMissing,
    ConsoleError,
}

impl EventPostFailure {
    pub fn from_status(status: u16) -> Option<Self> {
        match status {
            200..=299 => None,
            400 | 413 | 422 => Some(Self::InvalidBatch),
            401 | 403 => Some(Self::NotAuthorised),
            404 | 405 => Some(Self::EndpointMissing),
            _ => Some(Self::ConsoleError),
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::InvalidBatch => {
                "admin-console rejected the web access event batch as invalid; the batch was dropped"
            }
            Self::NotAuthorised => {
                "admin-console refused the gateway service token for web access events; check GATEWAY_TO_CONSOLE_TOKEN matches on both sides"
            }
            Self::EndpointMissing => {
                "admin-console has no web access events endpoint; it may be older than this gateway"
            }
            Self::ConsoleError => "admin-console failed to accept the web access event batch",
        }
    }
}

#[cfg(test)]
#[path = "event_delivery_tests.rs"]
mod tests;
