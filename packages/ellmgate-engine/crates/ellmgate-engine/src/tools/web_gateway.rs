use std::future::Future;
use std::time::Duration;

use ellmgate_gateway_api::web::{
    WebClientEvent, WebClientEventKind, WebClientEventOutcome, WebClientEventsRequest,
};
use futures_util::StreamExt;
use reqwest::{StatusCode, header};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::gateway::Endpoint;
use crate::tools::web_policy::Denial;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WebService {
    Search,
    Fetch,
}

impl WebService {
    fn path(self) -> &'static str {
        match self {
            Self::Search => "/api/v1/web-searches",
            Self::Fetch => "/api/v1/web-fetches",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Search => "Web search",
            Self::Fetch => "Web fetch",
        }
    }
}

const EVENTS_PATH: &str = "/api/v1/web-access-events";
const EVENTS_PER_REQUEST: usize = 20;
const EVENTS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EgressOutcome {
    Blocked,
    WouldBlock,
}

impl EgressOutcome {
    fn wire(self) -> WebClientEventOutcome {
        match self {
            Self::Blocked => WebClientEventOutcome::Blocked,
            Self::WouldBlock => WebClientEventOutcome::WouldBlock,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EgressEvent {
    pub outcome: EgressOutcome,
    pub host: String,
    pub detail: Option<Denial>,
}

impl EgressEvent {
    pub fn blocked(host: impl Into<String>) -> Self {
        Self {
            outcome: EgressOutcome::Blocked,
            host: host.into(),
            detail: None,
        }
    }

    pub fn would_block(host: impl Into<String>) -> Self {
        Self {
            outcome: EgressOutcome::WouldBlock,
            host: host.into(),
            detail: None,
        }
    }

    pub fn with_detail(self, detail: Denial) -> Self {
        Self {
            detail: Some(detail),
            ..self
        }
    }
}

pub(crate) fn egress_event_batches(events: &[EgressEvent]) -> Vec<WebClientEventsRequest> {
    let reportable: Vec<WebClientEvent> = events
        .iter()
        .filter(|event| !event.host.trim().is_empty())
        .map(|event| WebClientEvent {
            kind: WebClientEventKind::ShellEgress,
            outcome: event.outcome.wire(),
            host: event.host.trim().to_string(),
            detail: event.detail.as_ref().map(|denial| denial.detail),
            category_id: event
                .detail
                .as_ref()
                .and_then(|denial| denial.category_id.clone()),
        })
        .collect();
    reportable
        .chunks(EVENTS_PER_REQUEST)
        .map(|chunk| WebClientEventsRequest {
            events: chunk.to_vec(),
        })
        .collect()
}

pub(crate) async fn post_egress_events(endpoint: &Endpoint, events: &[EgressEvent]) {
    let Ok(builder) = crate::network_proxy::builder() else {
        return;
    };
    let Ok(client) = crate::gateway_device::client(builder.timeout(EVENTS_TIMEOUT)) else {
        return;
    };
    for batch in egress_event_batches(events) {
        let events = batch.events.len();
        let Ok(body) = serde_json::to_vec(&batch) else {
            tracing::warn!(
                events,
                "web access events could not be encoded for the gateway"
            );
            continue;
        };
        let url = format!("{}{EVENTS_PATH}", endpoint.base_url);
        let Ok(request) =
            crate::gateway_device::request(&client, reqwest::Method::POST, &url, &endpoint.token)
        else {
            tracing::warn!(
                events,
                "web access events were not sent because the gateway URL is invalid"
            );
            return;
        };
        let outcome = request
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .send()
            .await;
        match outcome {
            Ok(response) if !response.status().is_success() => {
                let status = response.status().as_u16();
                crate::gateway_device::observe(status, response.headers());
                tracing::warn!(
                    status,
                    events,
                    "the gateway refused the web access events report"
                );
            }
            Ok(_) => {
                tracing::debug!(events, "web access events reported to the gateway");
            }
            Err(error) => {
                tracing::warn!(
                    %error,
                    events,
                    "web access events could not be reported to the gateway"
                );
            }
        }
    }
}

pub(crate) fn report_shell_egress_with(
    resolve: fn() -> Option<Endpoint>,
    events: Vec<EgressEvent>,
) -> Option<std::thread::JoinHandle<()>> {
    if egress_event_batches(&events).is_empty() {
        return None;
    }
    std::thread::Builder::new()
        .name("web-egress-events".into())
        .spawn(move || {
            let Some(endpoint) = resolve() else {
                return;
            };
            let delivered = block_on(async {
                post_egress_events(&endpoint, &events).await;
                Ok(())
            });
            if let Err(error) = delivered {
                tracing::debug!(%error, "web access events reporter could not start");
            }
        })
        .ok()
}

pub fn report_shell_egress(events: Vec<EgressEvent>) {
    let _ = report_shell_egress_with(crate::gateway::endpoint, events);
}

pub(crate) fn block_on<T, F>(future: F) -> anyhow::Result<T>
where
    F: Future<Output = anyhow::Result<T>>,
{
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(future)
}

pub(crate) fn whole_number(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value
            .as_f64()
            .filter(|number| number.fract() == 0.0 && *number >= 0.0)
            .map(|number| number as u64)
    })
}

pub(crate) fn no_gateway_message(service: WebService) -> String {
    format!(
        "{} needs the Ellmgate gateway, and no gateway is configured for this workspace. Sign in to your organisation's Ellmgate so the admin console can provision one.",
        service.label()
    )
}

pub(crate) const WEB_REPLY_MAX_BYTES: usize = 16 * 1024 * 1024;
const IDEMPOTENCY_KEY_HEADER: &str = "Idempotency-Key";

pub(crate) const WEB_ACCESS_DENIED_MESSAGE: &str = "This organisation's web access policy does not permit that address. Do not try to reach it another way.";
pub(crate) const WEB_PRIVATE_ADDRESS_MESSAGE: &str =
    "That is a private or internal address. Only public internet addresses can be reached.";
pub(crate) const WEB_RATE_LIMITED_MESSAGE: &str =
    "Too many web requests in the last minute. Wait a moment before trying again.";
pub(crate) const WEB_FETCH_FAILED_MESSAGE: &str =
    "The page could not be fetched. Check the address or try another source.";

pub(crate) fn failure_message(
    service: WebService,
    status: StatusCode,
    code: Option<&str>,
) -> String {
    let label = service.label();
    match code {
        Some("web_access_denied") => WEB_ACCESS_DENIED_MESSAGE.to_string(),
        Some("web_private_address") => WEB_PRIVATE_ADDRESS_MESSAGE.to_string(),
        Some("web_rate_limited" | "rate_limited") => WEB_RATE_LIMITED_MESSAGE.to_string(),
        Some("web_fetch_failed") => WEB_FETCH_FAILED_MESSAGE.to_string(),
        Some("web_search_unavailable") => {
            format!("{label} is unavailable right now. Try again shortly.")
        }
        Some("invalid_request") => {
            format!("The gateway refused the {label} request as invalid. Check the arguments.")
        }
        Some("unauthorized") => {
            format!("{label} could not sign in to the Ellmgate gateway. Sign in again.")
        }
        _ => format!("{label} failed: HTTP {}", status.as_u16()),
    }
}

pub(crate) fn idempotency_key(service: WebService) -> anyhow::Result<String> {
    crate::house_headers::request_id().ok_or_else(|| {
        anyhow::anyhow!(
            "{} could not create a request key. Try again.",
            service.label()
        )
    })
}

async fn read_capped(service: WebService, response: reqwest::Response) -> anyhow::Result<Vec<u8>> {
    let lost = || anyhow::anyhow!("{} lost the gateway response.", service.label());
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| lost())?;
        if body.len().saturating_add(chunk.len()) > WEB_REPLY_MAX_BYTES {
            return Err(anyhow::anyhow!(
                "{} received a gateway response that is too large.",
                service.label()
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

struct Attempt<'a, Body> {
    endpoint: &'a Endpoint,
    service: WebService,
    body: &'a Body,
    idempotency_key: &'a str,
    timeout: Duration,
}

async fn send<Body: Serialize>(
    client: &reqwest::Client,
    attempt: Attempt<'_, Body>,
) -> anyhow::Result<reqwest::Response> {
    let Attempt {
        endpoint,
        service,
        body,
        idempotency_key,
        timeout,
    } = attempt;
    let url = format!("{}{}", endpoint.base_url, service.path());
    crate::gateway_device::request(client, reqwest::Method::POST, &url, &endpoint.token)?
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .header(IDEMPOTENCY_KEY_HEADER, idempotency_key)
        .timeout(timeout)
        .body(serde_json::to_vec(body)?)
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("{} could not reach the Ellmgate gateway.", service.label()))
}

pub(crate) async fn call<Body: Serialize, Reply: DeserializeOwned>(
    resolve: &dyn Fn() -> Option<Endpoint>,
    service: WebService,
    body: &Body,
    timeout: Duration,
) -> anyhow::Result<Reply> {
    let endpoint = resolve().ok_or_else(|| anyhow::anyhow!(no_gateway_message(service)))?;
    let client = crate::gateway_device::client(crate::network_proxy::builder()?)?;
    let key = idempotency_key(service)?;
    let attempt = |endpoint| Attempt {
        endpoint,
        service,
        body,
        idempotency_key: &key,
        timeout,
    };
    let first = send(&client, attempt(&endpoint)).await?;
    if let Some(refusal) = crate::gateway_device::observe(first.status().as_u16(), first.headers())
    {
        return Err(anyhow::anyhow!(refusal.message()));
    }
    let response = if first.status() == StatusCode::UNAUTHORIZED {
        let refreshed = resolve().ok_or_else(|| anyhow::anyhow!(no_gateway_message(service)))?;
        let retried = send(&client, attempt(&refreshed)).await?;
        crate::gateway_device::observe(retried.status().as_u16(), retried.headers());
        retried
    } else {
        first
    };
    let status = response.status();
    let header_code = response
        .headers()
        .get(ellmgate_engine_api::errors::ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = read_capped(service, response).await?;
    if !status.is_success() {
        let code = ellmgate_engine_api::errors::error_code_of(header_code.as_deref(), &bytes);
        tracing::debug!(
            status = status.as_u16(),
            code = code.as_deref().unwrap_or("none"),
            "the gateway refused a web tool call"
        );
        return Err(anyhow::anyhow!(failure_message(
            service,
            status,
            code.as_deref()
        )));
    }
    serde_json::from_slice::<ellmgate_gateway_api::common::Data<Reply>>(&bytes)
        .map(|envelope| envelope.data)
        .map_err(|_| {
            anyhow::anyhow!(
                "{} received an unrecognised response from the gateway.",
                service.label()
            )
        })
}
