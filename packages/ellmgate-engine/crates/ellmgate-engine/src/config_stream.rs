use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use futures_util::StreamExt;

use crate::AppState;
use crate::device_api::config_event::{CONFIG_CHANGED_EVENT, ConfigChangedEvent, EVENTS_PATH};
use crate::enrollment::console;
use crate::enrollment::managed::{self, AttachedProof};
use crate::enrollment::protocol::ProofPurpose;

const MIN_RECONNECT_MS: u64 = 5_000;
const MAX_RECONNECT_MS: u64 = 120_000;
const IMMEDIATE_MIN_INTERVAL_MS: u64 = 5_000;
const POLL_INTERVAL_MS: u64 = 60_000;
const MAX_EVENT_BYTES: usize = 64 * 1024;

pub(crate) enum StreamSignal {
    Refresh,
    Close,
    Ignore,
}

pub(crate) fn signal_for(event: &ellmgate_sse::Event) -> StreamSignal {
    match event.event.as_str() {
        CONFIG_CHANGED_EVENT if ConfigChangedEvent::decode(&event.data).is_some() => {
            StreamSignal::Refresh
        }
        ellmgate_sse::RESYNC_REQUIRED_EVENT => StreamSignal::Refresh,
        ellmgate_sse::STREAM_ERROR_EVENT => StreamSignal::Close,
        _ => StreamSignal::Ignore,
    }
}

pub(crate) enum DebounceAction {
    RunNow,
    ScheduleTrailing(u64),
    Absorbed,
}

pub(crate) fn decide_debounce(
    now_ms: u64,
    last_run_ms: u64,
    trailing_pending: bool,
) -> DebounceAction {
    if trailing_pending {
        return DebounceAction::Absorbed;
    }
    let elapsed = now_ms.saturating_sub(last_run_ms);
    if elapsed >= IMMEDIATE_MIN_INTERVAL_MS {
        DebounceAction::RunNow
    } else {
        DebounceAction::ScheduleTrailing(IMMEDIATE_MIN_INTERVAL_MS - elapsed)
    }
}

pub(crate) fn poll_due(now_ms: u64, last_run_ms: u64, trailing_pending: bool) -> bool {
    !trailing_pending && now_ms.saturating_sub(last_run_ms) >= POLL_INTERVAL_MS
}

pub async fn watch(state: AppState) {
    let last_run_ms = Arc::new(AtomicU64::new(0));
    let trailing_pending = Arc::new(AtomicBool::new(false));
    tokio::spawn(poll(
        state.clone(),
        last_run_ms.clone(),
        trailing_pending.clone(),
    ));
    let mut reconnect_ms = MIN_RECONNECT_MS;
    let mut last_event_id: Option<String> = None;
    loop {
        if let Some(response) = connect(&state, last_event_id.as_deref()).await {
            reconnect_ms = MIN_RECONNECT_MS;
            let seen = read_signals(response, |_| {
                on_config_changed(state.clone(), last_run_ms.clone(), trailing_pending.clone())
            })
            .await;
            if let Some(id) = seen.filter(|id| !id.is_empty()) {
                last_event_id = Some(id);
            }
        }
        tokio::time::sleep(Duration::from_millis(reconnect_ms)).await;
        reconnect_ms = (reconnect_ms * 2).min(MAX_RECONNECT_MS);
    }
}

async fn poll(state: AppState, last_run_ms: Arc<AtomicU64>, trailing_pending: Arc<AtomicBool>) {
    loop {
        tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;
        let now = crate::clock::now_ms();
        if poll_due(
            now,
            last_run_ms.load(Ordering::SeqCst),
            trailing_pending.load(Ordering::SeqCst),
        ) {
            last_run_ms.store(now, Ordering::SeqCst);
            refresh_config(state.clone()).await;
        }
    }
}

fn events_url(console_url: &str) -> Option<reqwest::Url> {
    let mut url = crate::gateway_device::allowed_transport_url(console_url)?;
    if url.query().is_some() {
        return None;
    }
    let path = format!("{}{EVENTS_PATH}", url.path().trim_end_matches('/'));
    url.set_path(&path);
    Some(url)
}

fn events_request(
    client: &reqwest::Client,
    url: reqwest::Url,
    bearer: &str,
    proof: Option<&AttachedProof>,
    last_event_id: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut request = crate::house_headers::house(client.get(url))
        .header("Accept", ellmgate_sse::CONTENT_TYPE)
        .header("Authorization", format!("Bearer {bearer}"));
    if let Some(id) = last_event_id {
        request = request.header("Last-Event-ID", id);
    }
    managed::attach(request, proof)
}

async fn connect(state: &AppState, last_event_id: Option<&str>) -> Option<reqwest::Response> {
    let console = console::resolve_admin_console_for(console::ConsoleConsumer::ConfigStream)
        .ok()
        .flatten()?;
    let url = events_url(console.url())?;
    let bearer = crate::provision::read_bearer()?;
    let anchor = crate::config_trust::resolve_anchor(&console, console::managed_dir())
        .await
        .ok()?
        .anchor;
    let proof = managed::request_proof(
        &console,
        ProofPurpose::Config,
        anchor.as_ref(),
        Some(&bearer),
    )
    .await
    .ok()?;
    let response = events_request(&state.client, url, &bearer, proof.as_ref(), last_event_id)
        .send()
        .await
        .ok()?;
    response.status().is_success().then_some(response)
}

pub(crate) async fn read_signals(
    response: reqwest::Response,
    mut on_refresh: impl FnMut(&ellmgate_sse::Event),
) -> Option<String> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if !ellmgate_sse::is_event_stream(content_type) {
        return None;
    }
    let mut parser = ellmgate_sse::Parser::new(ellmgate_sse::Limits {
        max_line_bytes: MAX_EVENT_BYTES,
        max_event_bytes: MAX_EVENT_BYTES,
    });
    let mut stream = response.bytes_stream();
    while let Some(Ok(bytes)) = stream.next().await {
        let Ok(events) = parser.push(&bytes) else {
            break;
        };
        for event in events {
            match signal_for(&event) {
                StreamSignal::Refresh => on_refresh(&event),
                StreamSignal::Close => return Some(event.id),
                StreamSignal::Ignore => {}
            }
        }
    }
    Some(parser.last_event_id().to_string())
}

fn on_config_changed(
    state: AppState,
    last_run_ms: Arc<AtomicU64>,
    trailing_pending: Arc<AtomicBool>,
) {
    let now = crate::clock::now_ms();
    match decide_debounce(
        now,
        last_run_ms.load(Ordering::SeqCst),
        trailing_pending.load(Ordering::SeqCst),
    ) {
        DebounceAction::Absorbed => {}
        DebounceAction::RunNow => {
            last_run_ms.store(now, Ordering::SeqCst);
            tokio::spawn(refresh_config(state));
        }
        DebounceAction::ScheduleTrailing(delay_ms) => {
            trailing_pending.store(true, Ordering::SeqCst);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                trailing_pending.store(false, Ordering::SeqCst);
                last_run_ms.store(crate::clock::now_ms(), Ordering::SeqCst);
                refresh_config(state).await;
            });
        }
    }
}

async fn refresh_config(state: AppState) {
    let outcome = crate::provision::run_config_refresh(&state).await;
    if wrote_fresh_config(&outcome) {
        crate::mcp_client::invalidate();
        crate::mcp_client::refresh_inventory(&state.client, true).await;
        crate::event_hub::publish(
            "global",
            crate::event_kind::EventKind::SettingsChanged,
            serde_json::json!({}),
        );
        crate::agents_md::resync_active().await;
    }
}

fn wrote_fresh_config(outcome: &crate::provision::Provisioned) -> bool {
    outcome.as_ref().is_ok_and(|result| !result.cached)
}

#[cfg(test)]
#[path = "config_stream_tests.rs"]
mod tests;
