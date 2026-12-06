use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(all(feature = "test-clock", not(debug_assertions), not(test)))]
compile_error!(
    "the test-clock feature lets a file move the engine clock and must never be built into a release binary"
);

#[cfg(feature = "test-clock")]
pub(crate) mod test_offset;

#[cfg(not(feature = "test-clock"))]
pub fn now_ms() -> u64 {
    system_now_ms()
}

#[cfg(feature = "test-clock")]
pub fn now_ms() -> u64 {
    system_now_ms().saturating_add(test_offset::current_offset_ms())
}

fn system_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

pub trait Clock: std::fmt::Debug + Send + Sync {
    fn now_ms(&self) -> u64;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        now_ms()
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Debug)]
pub struct TestClock {
    millis: std::sync::atomic::AtomicU64,
}

#[cfg(any(test, feature = "testing"))]
impl TestClock {
    pub fn new(start_ms: u64) -> Self {
        Self {
            millis: std::sync::atomic::AtomicU64::new(start_ms),
        }
    }

    pub fn advance_ms(&self, delta_ms: u64) {
        self.millis
            .fetch_add(delta_ms, std::sync::atomic::Ordering::SeqCst);
    }
}

#[cfg(any(test, feature = "testing"))]
impl Clock for TestClock {
    fn now_ms(&self) -> u64 {
        self.millis.load(std::sync::atomic::Ordering::SeqCst)
    }
}

pub fn iso8601_millis(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let millis = ms % 1000;
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    let (year, month, day) = civil_from_days(days);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

pub fn parse_iso8601_millis(value: &str) -> Option<u64> {
    let text = value.trim();
    let (date, rest) = text.split_once('T')?;
    let mut date_parts = date.split('-');
    let year = fixed_width_number(date_parts.next()?, 4)?;
    let month = fixed_width_number(date_parts.next()?, 2)?;
    let day = fixed_width_number(date_parts.next()?, 2)?;
    if date_parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (wall_clock, offset_seconds) = split_utc_offset(rest)?;
    let mut clock_parts = wall_clock.split(':');
    let hour = fixed_width_number(clock_parts.next()?, 2)?;
    let minute = fixed_width_number(clock_parts.next()?, 2)?;
    let seconds_field = clock_parts.next()?;
    if clock_parts.next().is_some() {
        return None;
    }
    let second = fixed_width_number(second_text(seconds_field), 2)?;
    let fraction_millis = fraction_millis(seconds_field)?;
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }

    let seconds = days_from_civil(year, month, day)
        .checked_mul(86_400)?
        .checked_add(hour * 3600 + minute * 60 + second.min(59))?
        .checked_sub(offset_seconds)?;
    u64::try_from(seconds)
        .ok()?
        .checked_mul(1000)?
        .checked_add(fraction_millis)
}

fn fixed_width_number(text: &str, width: usize) -> Option<i64> {
    if text.len() != width || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn second_text(seconds_field: &str) -> &str {
    seconds_field
        .split_once('.')
        .map_or(seconds_field, |(second, _)| second)
}

fn fraction_millis(seconds_field: &str) -> Option<u64> {
    let Some((_, text)) = seconds_field.split_once('.') else {
        return Some(0);
    };
    if text.is_empty() || text.len() > 9 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let digits = text.as_bytes();
    let mut millis = 0u64;
    for index in 0..3 {
        let digit = digits.get(index).map_or(0, |byte| u64::from(byte - b'0'));
        millis = millis * 10 + digit;
    }
    Some(millis)
}

fn split_utc_offset(value: &str) -> Option<(&str, i64)> {
    if let Some(wall_clock) = value.strip_suffix('Z') {
        return Some((wall_clock, 0));
    }
    let index = value.rfind(['+', '-'])?;
    let (wall_clock, offset) = value.split_at(index);
    let sign = if offset.starts_with('-') { -1 } else { 1 };
    let (hours, minutes) = offset.get(1..)?.split_once(':')?;
    let hours = fixed_width_number(hours, 2)?;
    let minutes = fixed_width_number(minutes, 2)?;
    if hours > 23 || minutes > 59 {
        return None;
    }
    Some((wall_clock, sign * (hours * 3600 + minutes * 60)))
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

pub fn to_date_string(ms: u64) -> String {
    const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let days = ((ms / 1000) as i64).div_euclid(86400);
    let (year, month, day) = civil_from_days(days);
    let weekday = (((days % 7) + 4) % 7 + 7) % 7;
    format!(
        "{} {} {:02} {:04}",
        WEEKDAYS[weekday as usize],
        MONTHS[(month - 1) as usize],
        day,
        year
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_js_to_iso_string() {
        assert_eq!(
            iso8601_millis(1_785_059_478_377),
            "2026-07-26T09:51:18.377Z"
        );
        assert_eq!(iso8601_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(to_date_string(0), "Thu Jan 01 1970");
        assert_eq!(to_date_string(1_785_059_478_377), "Sun Jul 26 2026");
        assert_eq!(
            iso8601_millis(1_700_000_000_000),
            "2023-11-14T22:13:20.000Z"
        );
    }

    #[test]
    fn parses_every_shape_a_gateway_timestamp_arrives_in() {
        assert_eq!(parse_iso8601_millis("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_iso8601_millis("2026-07-26T09:51:18.377Z"),
            Some(1_785_059_478_377)
        );
        assert_eq!(
            parse_iso8601_millis("2026-07-26T09:51:18.377123456Z"),
            Some(1_785_059_478_377)
        );
        assert_eq!(
            parse_iso8601_millis("2026-07-26T19:51:18.377+10:00"),
            Some(1_785_059_478_377)
        );
        assert_eq!(
            parse_iso8601_millis("2026-07-25T23:51:18.377-10:00"),
            Some(1_785_059_478_377)
        );
        assert_eq!(
            parse_iso8601_millis("  2026-07-26T09:51:18.377Z  "),
            Some(1_785_059_478_377)
        );
    }

    #[test]
    fn round_trips_against_the_renderer() {
        for millis in [
            0,
            1_000,
            1_700_000_000_000,
            1_785_059_478_377,
            4_102_444_800_000,
        ] {
            assert_eq!(
                parse_iso8601_millis(&iso8601_millis(millis)),
                Some(millis),
                "{millis}"
            );
        }
    }

    #[test]
    fn refuses_anything_that_is_not_an_instant() {
        for candidate in [
            "",
            "not a date",
            "2026-07-26",
            "2026-07-26T09:51:18",
            "2026-07-26 09:51:18Z",
            "2026-13-01T00:00:00Z",
            "2026-00-01T00:00:00Z",
            "2026-07-32T00:00:00Z",
            "2026-07-26T24:00:00Z",
            "2026-07-26T09:61:00Z",
            "2026-07-26T09:51:18.Z",
            "2026-07-26T09:51:18.3771234567Z",
            "2026-07-26T09:51:18+25:00",
            "26-07-26T09:51:18Z",
            "1969-12-31T23:59:59Z",
        ] {
            assert_eq!(parse_iso8601_millis(candidate), None, "{candidate:?}");
        }
    }
}
