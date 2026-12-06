use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
}

pub(crate) fn random_u64() -> Option<u64> {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(u64::from_le_bytes(bytes))
}

pub fn uuid_v7() -> Option<String> {
    let mut random = [0u8; 10];
    getrandom::getrandom(&mut random).ok()?;
    Some(ellmgate_engine_api::request_id::uuid_v7(now_ms(), random))
}

#[cfg(test)]
#[path = "ids_tests.rs"]
mod tests;
