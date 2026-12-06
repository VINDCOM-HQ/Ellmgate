use serde::Serialize;
use serde::de::DeserializeOwned;
use tracing::warn;

use crate::error::{GatewayError, Result};

pub fn decode<T: DeserializeOwned>(reply: impl Serialize) -> Result<T> {
    serde_json::to_value(reply)
        .and_then(serde_json::from_value)
        .map_err(|error| {
            warn!(
                category = ?error.classify(),
                shape = std::any::type_name::<T>(),
                "admin console reply does not match the gateway native contract"
            );
            GatewayError::AdminConsoleUnavailable
        })
}

#[cfg(test)]
#[path = "console_reply_tests.rs"]
mod tests;
