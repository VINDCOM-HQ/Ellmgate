use std::cell::Cell;
use std::time::Duration;

use super::{REPLACE_RETRY_DELAYS, is_transient_replace_error, with_replace_retries};

const NO_WAIT: [Duration; 3] = [Duration::ZERO, Duration::ZERO, Duration::ZERO];

fn os_error(code: i32) -> std::io::Error {
    std::io::Error::from_raw_os_error(code)
}

#[test]
fn only_access_denied_and_sharing_violations_count_as_transient() {
    assert!(is_transient_replace_error(&os_error(5)));
    assert!(is_transient_replace_error(&os_error(32)));
    assert!(!is_transient_replace_error(&os_error(2)));
    assert!(!is_transient_replace_error(&os_error(112)));
    assert!(!is_transient_replace_error(&std::io::Error::other(
        "no code"
    )));
}

#[test]
fn a_replace_refused_while_the_target_is_briefly_open_is_retried_until_it_succeeds() {
    let attempts = Cell::new(0);
    let result = with_replace_retries(
        || {
            attempts.set(attempts.get() + 1);
            if attempts.get() < 3 {
                Err(os_error(5))
            } else {
                Ok("replaced")
            }
        },
        &NO_WAIT,
    );
    assert_eq!(result.expect("replaced"), "replaced");
    assert_eq!(attempts.get(), 3);
}

#[test]
fn any_other_failure_is_returned_at_once_without_retrying() {
    let attempts = Cell::new(0);
    let result: std::io::Result<()> = with_replace_retries(
        || {
            attempts.set(attempts.get() + 1);
            Err(os_error(112))
        },
        &NO_WAIT,
    );
    assert_eq!(result.expect_err("disk full").raw_os_error(), Some(112));
    assert_eq!(attempts.get(), 1);
}

#[test]
fn a_target_that_stays_locked_gives_up_after_the_bounded_schedule() {
    let attempts = Cell::new(0);
    let result: std::io::Result<()> = with_replace_retries(
        || {
            attempts.set(attempts.get() + 1);
            Err(os_error(32))
        },
        &NO_WAIT,
    );
    assert_eq!(result.expect_err("still locked").raw_os_error(), Some(32));
    assert_eq!(attempts.get(), NO_WAIT.len() + 1);
}

#[test]
fn the_production_schedule_is_bounded_to_a_few_seconds_in_total() {
    let total: Duration = REPLACE_RETRY_DELAYS.iter().sum();
    assert!(total <= Duration::from_secs(2), "{total:?}");
    assert!(total >= Duration::from_secs(1), "{total:?}");
    assert!(REPLACE_RETRY_DELAYS.len() >= 5);
}
