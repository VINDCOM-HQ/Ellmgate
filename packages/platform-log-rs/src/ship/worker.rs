use std::time::{Duration, SystemTime};

use super::batch::Batch;
use super::ids::{random_u64, uuid_v7};
use super::record::MAX_BATCH_BYTES;
use super::retry::{backoff_delay, jittered, parse_retry_after, MAX_BACKOFF};
use super::{
    Destination, LogShipper, Proof, RefusalVerdict, CLIENT_HEADER, ERROR_CODE_HEADER,
    IDEMPOTENCY_KEY_HEADER, IN_PROGRESS_CODE, REQUEST_ID_HEADER,
};

const BACKOFF_CAP_ATTEMPT: u32 = 10;
const MIN_RETRY_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    Accepted,
    Retry,
    Split,
    Refused,
    Rejected,
}

pub fn classify(status: u16, error_code: Option<&str>) -> Class {
    match status {
        200..=299 => Class::Accepted,
        400 | 413 => Class::Split,
        401 | 403 => Class::Refused,
        409 if error_code == Some(IN_PROGRESS_CODE) => Class::Retry,
        429 | 500..=599 => Class::Retry,
        _ => Class::Rejected,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pause {
    Idle,
    Backoff,
    After(Duration),
    Hold,
}

enum Delivery {
    NotSent,
    Answered(Class, Option<Duration>),
    Refused(RefusalVerdict),
}

enum Finish {
    Delivered,
    Split,
    Dropped,
}

pub(crate) fn stage_next(shipper: &LogShipper) -> Option<(String, Vec<u8>)> {
    let mut pending = shipper.inner.pending.lock().ok()?;
    if pending.is_empty() {
        let records = shipper
            .inner
            .queue
            .lock()
            .ok()?
            .take_within(shipper.batch_size(), MAX_BATCH_BYTES);
        let count = records.len() as u64;
        match Batch::new(records) {
            Some(batch) => pending.push_back(batch),
            None => {
                shipper.add_dropped(count);
                return None;
            }
        }
    }
    pending
        .front()
        .map(|batch| (batch.key().to_string(), batch.body().to_vec()))
}

fn finish(shipper: &LogShipper, key: &str, outcome: Finish) {
    let Ok(mut pending) = shipper.inner.pending.lock() else {
        return;
    };
    if pending.front().is_none_or(|batch| batch.key() != key) {
        return;
    }
    let Some(batch) = pending.pop_front() else {
        return;
    };
    match outcome {
        Finish::Delivered => {}
        Finish::Dropped => shipper.add_dropped(batch.len() as u64),
        Finish::Split => match batch.split() {
            Some((first, second)) => {
                pending.push_front(second);
                pending.push_front(first);
            }
            None => shipper.add_dropped(1),
        },
    }
}

fn authorization_header(bearer: &secrecy::SecretString) -> Option<reqwest::header::HeaderValue> {
    use secrecy::ExposeSecret;
    let token = bearer.expose_secret();
    if token.is_empty() {
        return None;
    }
    let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
    value.set_sensitive(true);
    Some(value)
}

fn header_text<'a>(response: &'a reqwest::Response, name: &str) -> Option<&'a str> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
}

async fn prove(destination: &Destination, bearer: secrecy::SecretString) -> Option<Proof> {
    match &destination.proof {
        Some(prove) => prove(bearer).await,
        None => Some(Proof {
            headers: Vec::new(),
            on_refusal: None,
        }),
    }
}

async fn send(
    client: &reqwest::Client,
    destination: &Destination,
    key: &str,
    body: Vec<u8>,
) -> Delivery {
    let Some(bearer) = (destination.bearer)() else {
        return Delivery::NotSent;
    };
    let Some(authorization) = authorization_header(&bearer) else {
        return Delivery::NotSent;
    };
    let Some(proof) = prove(destination, bearer).await else {
        return Delivery::NotSent;
    };
    let mut request = client
        .post(&destination.endpoint)
        .header(reqwest::header::AUTHORIZATION, authorization)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json")
        .header(CLIENT_HEADER, destination.client.as_str())
        .header(IDEMPOTENCY_KEY_HEADER, key);
    if let Some(request_id) = uuid_v7() {
        request = request.header(REQUEST_ID_HEADER, request_id);
    }
    for (name, value) in proof.headers {
        request = request.header(name, value);
    }
    let Ok(response) = request.body(body).send().await else {
        return Delivery::Answered(Class::Retry, None);
    };
    let class = classify(
        response.status().as_u16(),
        header_text(&response, ERROR_CODE_HEADER),
    );
    if class == Class::Refused {
        return Delivery::Refused(match proof.on_refusal {
            Some(handle) => handle(response).await,
            None => RefusalVerdict::Refused,
        });
    }
    let retry_after = header_text(&response, reqwest::header::RETRY_AFTER.as_str())
        .and_then(|value| parse_retry_after(value, SystemTime::now()));
    Delivery::Answered(class, retry_after)
}

pub(crate) fn build_client(shipper: &LogShipper) -> Option<reqwest::Client> {
    let builder = match &shipper.inner.options.client_setup {
        Some(setup) => setup(reqwest::Client::builder()),
        None => reqwest::Client::builder(),
    };
    builder
        .timeout(shipper.inner.options.request_timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()
}

fn suspend(shipper: &LogShipper) {
    shipper.add_dropped(shipper.queued() as u64);
    shipper.configure(None);
}

pub(crate) async fn flush(shipper: &LogShipper, client: &reqwest::Client) -> Pause {
    loop {
        let Some(destination) = shipper.destination() else {
            return Pause::Idle;
        };
        let Some((key, body)) = stage_next(shipper) else {
            return Pause::Idle;
        };
        match send(client, &destination, &key, body).await {
            Delivery::NotSent => return Pause::Backoff,
            Delivery::Answered(Class::Accepted, _) => finish(shipper, &key, Finish::Delivered),
            Delivery::Answered(Class::Split, _) => finish(shipper, &key, Finish::Split),
            Delivery::Answered(Class::Rejected | Class::Refused, _) => {
                finish(shipper, &key, Finish::Dropped)
            }
            Delivery::Answered(Class::Retry, after) => {
                return after.map_or(Pause::Backoff, Pause::After)
            }
            Delivery::Refused(verdict) => {
                finish(shipper, &key, Finish::Dropped);
                if verdict == RefusalVerdict::Revoked {
                    suspend(shipper);
                }
                return Pause::Hold;
            }
        }
    }
}

pub(crate) fn wait_for(pause: Pause, attempt: u32) -> (Duration, u32) {
    match pause {
        Pause::Idle => (Duration::ZERO, 0),
        Pause::Backoff => {
            let next = attempt.saturating_add(1).min(BACKOFF_CAP_ATTEMPT);
            (
                jittered(backoff_delay(next), random_u64().unwrap_or(0)),
                next,
            )
        }
        Pause::After(wait) => (
            wait.max(MIN_RETRY_WAIT),
            attempt.saturating_add(1).min(BACKOFF_CAP_ATTEMPT),
        ),
        Pause::Hold => (MAX_BACKOFF, BACKOFF_CAP_ATTEMPT),
    }
}

pub(crate) async fn run(shipper: LogShipper) {
    let Some(client) = build_client(&shipper) else {
        return;
    };
    let mut pause = Pause::Idle;
    let mut attempt = 0u32;
    loop {
        let (wait, next) = wait_for(pause, attempt);
        attempt = next;
        if pause == Pause::Idle {
            tokio::select! {
                _ = tokio::time::sleep(shipper.inner.options.flush_interval) => {}
                _ = shipper.inner.wake.notified() => {}
            }
        } else {
            tokio::time::sleep(wait).await;
        }
        pause = flush(&shipper, &client).await;
    }
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
