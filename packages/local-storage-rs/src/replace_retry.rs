use std::time::Duration;

const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;

pub(crate) const REPLACE_RETRY_DELAYS: [Duration; 14] = [
    Duration::from_millis(1),
    Duration::from_millis(2),
    Duration::from_millis(4),
    Duration::from_millis(8),
    Duration::from_millis(16),
    Duration::from_millis(32),
    Duration::from_millis(64),
    Duration::from_millis(128),
    Duration::from_millis(250),
    Duration::from_millis(250),
    Duration::from_millis(250),
    Duration::from_millis(250),
    Duration::from_millis(250),
    Duration::from_millis(250),
];

pub(crate) fn is_transient_replace_error(error: &std::io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)
    )
}

pub(crate) fn with_replace_retries<T>(
    mut attempt: impl FnMut() -> std::io::Result<T>,
    delays: &[Duration],
) -> std::io::Result<T> {
    let mut remaining = delays.iter();
    loop {
        match attempt() {
            Ok(value) => return Ok(value),
            Err(error) if is_transient_replace_error(&error) => match remaining.next() {
                Some(delay) => std::thread::sleep(*delay),
                None => return Err(error),
            },
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
#[path = "replace_retry_tests.rs"]
mod tests;
