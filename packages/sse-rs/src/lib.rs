mod emit;
mod parse;
#[cfg(feature = "stream")]
mod stream;

use std::time::Duration;

pub use emit::{
    EncodeError, EventIds, encode_comment, encode_data, encode_event, encode_named, encode_retry,
};
pub use parse::{Event, Limits, ParseError, Parser};
#[cfg(feature = "stream")]
pub use stream::with_keepalive;

pub const CONTENT_TYPE: &str = "text/event-stream";
pub const DEFAULT_EVENT: &str = "message";
pub const RESYNC_REQUIRED_EVENT: &str = "stream.resync_required";
pub const STREAM_ERROR_EVENT: &str = "stream.error";
pub const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
pub const KEEPALIVE_TEXT: &str = " keepalive";
pub const KEEPALIVE_FRAME: &str = ": keepalive\n\n";
pub const RETRY_MS: u64 = 5_000;
pub const RETRY: Duration = Duration::from_millis(RETRY_MS);

#[must_use]
pub fn is_event_stream(content_type: Option<&str>) -> bool {
    content_type
        .and_then(|value| value.split(';').next())
        .is_some_and(|essence| essence.trim().eq_ignore_ascii_case(CONTENT_TYPE))
}
