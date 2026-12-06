use crate::{EidClock, EidError, EidStamp, MAX_SEQUENCE, MAX_TIME_MS};

fn stamp(time_ms: u64, sequence: u16) -> EidStamp {
    EidStamp::new(time_ms, sequence).unwrap()
}

#[test]
fn first_issue_uses_wall_time() {
    let mut clock = EidClock::new();
    assert_eq!(clock.issue(1234), stamp(1234, 0));
    assert_eq!(clock.last(), Some(stamp(1234, 0)));
}

#[test]
fn same_millisecond_increments_sequence() {
    let mut clock = EidClock::new();
    let issued: Vec<_> = (0..4).map(|_| clock.issue(10)).collect();
    assert_eq!(
        issued,
        vec![stamp(10, 0), stamp(10, 1), stamp(10, 2), stamp(10, 3)]
    );
}

#[test]
fn backwards_clock_never_goes_down() {
    let mut clock = EidClock::new();
    let issued: Vec<_> = [500, 100, 0, 499, 500, 501]
        .into_iter()
        .map(|wall| clock.issue(wall))
        .collect();
    assert!(issued.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(issued[5], stamp(501, 0));
}

#[test]
fn sequence_overflow_carries_into_next_millisecond() {
    let mut clock = EidClock::new();
    let issued: Vec<_> = (0..=u32::from(MAX_SEQUENCE) + 2)
        .map(|_| clock.issue(7))
        .collect();
    assert_eq!(issued[usize::from(MAX_SEQUENCE)], stamp(7, MAX_SEQUENCE));
    assert_eq!(issued[usize::from(MAX_SEQUENCE) + 1], stamp(8, 0));
    assert_eq!(issued[usize::from(MAX_SEQUENCE) + 2], stamp(8, 1));
    assert!(issued.windows(2).all(|pair| pair[0] < pair[1]));
}

#[test]
fn wall_time_beyond_range_is_clamped() {
    let mut clock = EidClock::new();
    assert_eq!(clock.issue(u64::MAX), stamp(MAX_TIME_MS, 0));
    assert_eq!(clock.issue(u64::MAX), stamp(MAX_TIME_MS, 1));
}

#[test]
fn exhausted_clock_saturates() {
    let mut clock = EidClock::starting_at(stamp(MAX_TIME_MS, MAX_SEQUENCE));
    assert_eq!(clock.issue(MAX_TIME_MS), stamp(MAX_TIME_MS, MAX_SEQUENCE));
}

#[test]
fn stamp_rejects_out_of_range_parts() {
    assert_eq!(
        EidStamp::new(MAX_TIME_MS + 1, 0),
        Err(EidError::TimeOutOfRange)
    );
    assert_eq!(
        EidStamp::new(0, MAX_SEQUENCE + 1),
        Err(EidError::SequenceOutOfRange)
    );
}

#[test]
fn year_three_thousand_fits() {
    let year_3000_ms = 32_503_680_000_000;
    let mut clock = EidClock::new();
    assert_eq!(clock.issue(year_3000_ms), stamp(year_3000_ms, 0));
}
