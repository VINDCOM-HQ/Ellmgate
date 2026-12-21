use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

pub(crate) const HEADER: &str = "x-ellmgate-console-contract";
pub(crate) const MAX_ADVERTISED: u32 = 10_000;
pub(crate) const FIRST_CONTRACT: u32 = 1;
pub(crate) const RELEASE_CONTRACT: u32 = 2;

pub(crate) const HEARTBEAT_CONFIG_CONTRACT: u32 = FIRST_CONTRACT;
pub(crate) const HEARTBEAT_EXECUTION: u32 = FIRST_CONTRACT;
pub(crate) const HEARTBEAT_ENGINE_UPDATE_REQUIRED: u32 = FIRST_CONTRACT;
pub(crate) const AUDIT_POLICY_ACTIONS: u32 = FIRST_CONTRACT;
pub(crate) const AUDIT_SIGNED_RECORDS: u32 = FIRST_CONTRACT;
pub(crate) const AUDIT_BLOCK_DETAILS: u32 = FIRST_CONTRACT;
pub(crate) const AUDIT_HARNESS_ACTIONS: u32 = RELEASE_CONTRACT;

fn advertised_by_console() -> &'static Mutex<HashMap<String, Option<u32>>> {
    static ADVERTISED: OnceLock<Mutex<HashMap<String, Option<u32>>>> = OnceLock::new();
    ADVERTISED.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn parse(value: Option<&str>) -> Option<u32> {
    let text = value?.trim();
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<u32>()
        .ok()
        .filter(|number| (1..=MAX_ADVERTISED).contains(number))
}

pub(crate) fn from_headers(headers: &reqwest::header::HeaderMap) -> Option<u32> {
    parse(headers.get(HEADER).and_then(|value| value.to_str().ok()))
}

pub(crate) fn record(console_url: &str, advertised: Option<u32>) -> bool {
    let Ok(mut known) = advertised_by_console().lock() else {
        return false;
    };
    let previous = known.insert(console_url.to_string(), advertised);
    let raised = previous.flatten().unwrap_or(0) < advertised.unwrap_or(0);
    if previous != Some(advertised) {
        tracing::info!(
            event = "console_contract",
            advertised = advertised.unwrap_or(0),
            "the admin console advertised its contract"
        );
    }
    raised
}

pub(crate) fn record_reply(console_url: &str, headers: &reqwest::header::HeaderMap) -> bool {
    record(console_url, from_headers(headers))
}

pub(crate) fn advertised(console_url: &str) -> Option<u32> {
    advertised_by_console()
        .lock()
        .ok()
        .and_then(|known| known.get(console_url).copied().flatten())
}

pub(crate) fn accepts(advertised: Option<u32>, needed: u32) -> bool {
    needed == 0 || advertised.unwrap_or(0) >= needed
}

#[cfg(not(test))]
pub(crate) fn for_configured_console() -> Option<u32> {
    let console = crate::enrollment::console::resolve_admin_console()
        .ok()
        .flatten()?;
    advertised(console.url())
}

#[cfg(test)]
#[path = "console_contract_tests.rs"]
mod tests;
