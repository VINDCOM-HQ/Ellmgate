use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use futures::stream::{BoxStream, StreamExt};

use super::{ChatEvent, ProviderError};

pub const FIRST_RESPONSE_TIMEOUT_ENV: &str = "GATEWAY_PROVIDER_FIRST_RESPONSE_TIMEOUT_SECS";
pub const STREAM_IDLE_TIMEOUT_ENV: &str = "GATEWAY_PROVIDER_STREAM_IDLE_TIMEOUT_SECS";

const DEFAULT_FIRST_RESPONSE_SECS: u64 = 90;
const DEFAULT_STREAM_IDLE_SECS: u64 = 240;
const MIN_TIMEOUT_SECS: u64 = 5;
const MAX_FIRST_RESPONSE_SECS: u64 = 120;
const MAX_STREAM_IDLE_SECS: u64 = 290;

pub const OPEN_ATTEMPTS_BUDGET: Duration = Duration::from_secs(240);

pub type ProviderStream = BoxStream<'static, Result<ChatEvent, ProviderError>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamDeadlines {
    pub first_response: Duration,
    pub idle: Duration,
}

impl StreamDeadlines {
    #[must_use]
    pub fn from_settings(first_response: Option<&str>, idle: Option<&str>) -> Self {
        Self {
            first_response: parse_timeout(
                first_response,
                DEFAULT_FIRST_RESPONSE_SECS,
                MAX_FIRST_RESPONSE_SECS,
            ),
            idle: parse_timeout(idle, DEFAULT_STREAM_IDLE_SECS, MAX_STREAM_IDLE_SECS),
        }
    }

    #[must_use]
    pub fn configured() -> Self {
        static CONFIGURED: OnceLock<StreamDeadlines> = OnceLock::new();
        *CONFIGURED.get_or_init(|| {
            Self::from_settings(
                std::env::var(FIRST_RESPONSE_TIMEOUT_ENV).ok().as_deref(),
                std::env::var(STREAM_IDLE_TIMEOUT_ENV).ok().as_deref(),
            )
        })
    }
}

fn parse_timeout(raw: Option<&str>, default_secs: u64, max_secs: u64) -> Duration {
    let secs = raw
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map_or(default_secs, |value| {
            value.clamp(MIN_TIMEOUT_SECS, max_secs)
        });
    Duration::from_secs(secs)
}

pub async fn open_guarded<F>(
    deadlines: StreamDeadlines,
    open: F,
) -> Result<ProviderStream, ProviderError>
where
    F: Future<Output = Result<ProviderStream, ProviderError>>,
{
    match tokio::time::timeout(deadlines.first_response, open).await {
        Ok(Ok(stream)) => Ok(with_idle_timeout(stream, deadlines.idle)),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(ProviderError::Timeout),
    }
}

pub fn with_idle_timeout(stream: ProviderStream, idle: Duration) -> ProviderStream {
    futures::stream::unfold(Some(stream), move |state| async move {
        let mut stream = state?;
        match tokio::time::timeout(idle, stream.next()).await {
            Ok(Some(item)) => Some((item, Some(stream))),
            Ok(None) => None,
            Err(_) => Some((Err(ProviderError::Timeout), None)),
        }
    })
    .boxed()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEADLINES: StreamDeadlines = StreamDeadlines {
        first_response: Duration::from_secs(90),
        idle: Duration::from_secs(240),
    };

    fn delta(text: &str) -> Result<ChatEvent, ProviderError> {
        Ok(ChatEvent::Delta(text.to_string()))
    }

    #[test]
    fn settings_default_clamp_and_ignore_garbage() {
        assert_eq!(StreamDeadlines::from_settings(None, None), DEADLINES);
        let low = StreamDeadlines::from_settings(Some("1"), Some("1"));
        assert_eq!(low.first_response, Duration::from_secs(MIN_TIMEOUT_SECS));
        assert_eq!(low.idle, Duration::from_secs(MIN_TIMEOUT_SECS));
        let high = StreamDeadlines::from_settings(Some("99999"), Some("99999"));
        assert_eq!(
            high.first_response,
            Duration::from_secs(MAX_FIRST_RESPONSE_SECS)
        );
        assert_eq!(high.idle, Duration::from_secs(MAX_STREAM_IDLE_SECS));
        let custom = StreamDeadlines::from_settings(Some(" 45 "), Some("nope"));
        assert_eq!(custom.first_response, Duration::from_secs(45));
        assert_eq!(custom.idle, Duration::from_secs(DEFAULT_STREAM_IDLE_SECS));
    }

    #[tokio::test(start_paused = true)]
    async fn a_provider_that_never_answers_times_out_instead_of_hanging() {
        let open = futures::future::pending::<Result<ProviderStream, ProviderError>>();
        let result = open_guarded(DEADLINES, open).await;
        assert!(matches!(result, Err(ProviderError::Timeout)));
    }

    #[tokio::test(start_paused = true)]
    async fn an_open_error_passes_through_untouched() {
        let open = async { Err::<ProviderStream, _>(ProviderError::Unauthorized) };
        assert!(matches!(
            open_guarded(DEADLINES, open).await,
            Err(ProviderError::Unauthorized)
        ));
    }

    #[test]
    fn every_gateway_deadline_ends_before_the_http_client_limit_and_the_client_deadlines() {
        let client_deadline = Duration::from_secs(330);
        let http_client_limit = super::super::common::REQUEST_TIMEOUT;
        assert!(Duration::from_secs(MAX_STREAM_IDLE_SECS) < http_client_limit);
        assert!(Duration::from_secs(MAX_STREAM_IDLE_SECS) < client_deadline);
        assert!(OPEN_ATTEMPTS_BUDGET < client_deadline);
        assert!(Duration::from_secs(MAX_FIRST_RESPONSE_SECS) < OPEN_ATTEMPTS_BUDGET);
    }

    #[tokio::test(start_paused = true)]
    async fn headers_without_a_first_event_wait_the_idle_window_then_end() {
        let open =
            async { Ok::<ProviderStream, ProviderError>(futures::stream::pending().boxed()) };
        let mut stream = open_guarded(DEADLINES, open).await.expect("opened");
        let started = tokio::time::Instant::now();
        assert!(matches!(
            stream.next().await,
            Some(Err(ProviderError::Timeout))
        ));
        assert_eq!(started.elapsed(), DEADLINES.idle);
        assert!(stream.next().await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_stream_that_goes_quiet_mid_response_times_out() {
        let upstream = futures::stream::iter(vec![delta("hello")])
            .chain(futures::stream::pending())
            .boxed();
        let mut stream = with_idle_timeout(upstream, DEADLINES.idle);
        assert!(matches!(stream.next().await, Some(Ok(ChatEvent::Delta(_)))));
        let started = tokio::time::Instant::now();
        assert!(matches!(
            stream.next().await,
            Some(Err(ProviderError::Timeout))
        ));
        assert_eq!(started.elapsed(), DEADLINES.idle);
        assert!(stream.next().await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_healthy_stream_is_passed_through_and_ends_normally() {
        let upstream = futures::stream::iter(vec![delta("a"), delta("b")]).boxed();
        let items: Vec<_> = with_idle_timeout(upstream, DEADLINES.idle).collect().await;
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(Result::is_ok));
    }
}
