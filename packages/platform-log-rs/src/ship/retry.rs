use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_BACKOFF: Duration = Duration::from_secs(300);
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

pub fn backoff_delay(attempt: u32) -> Duration {
    if attempt == 0 {
        return Duration::ZERO;
    }
    let exponent = attempt.saturating_sub(1).min(16);
    Duration::from_secs(1u64 << exponent).min(MAX_BACKOFF)
}

pub fn jittered(base: Duration, random: u64) -> Duration {
    let half = base / 2;
    let span = u64::try_from(half.as_millis()).unwrap_or(u64::MAX);
    let offset = if span == 0 {
        0
    } else {
        random % span.saturating_add(1)
    };
    half + Duration::from_millis(offset)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let month = i64::from(month);
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn number(text: &str, digits: usize) -> Option<u32> {
    if text.len() != digits || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn clock(text: &str) -> Option<i64> {
    let parts: Vec<&str> = text.split(':').collect();
    let [hours, minutes, seconds] = parts.as_slice() else {
        return None;
    };
    let hours = number(hours, 2).filter(|value| *value < 24)?;
    let minutes = number(minutes, 2).filter(|value| *value < 60)?;
    let seconds = number(seconds, 2).filter(|value| *value < 61)?;
    Some(i64::from(hours) * 3600 + i64::from(minutes) * 60 + i64::from(seconds))
}

pub fn parse_http_date(value: &str) -> Option<SystemTime> {
    let (weekday, rest) = value.split_once(", ")?;
    if !WEEKDAYS.contains(&weekday) {
        return None;
    }
    let parts: Vec<&str> = rest.split(' ').collect();
    let [day, month, year, time, zone] = parts.as_slice() else {
        return None;
    };
    if *zone != "GMT" {
        return None;
    }
    let day = number(day, 2).filter(|day| (1..=31).contains(day))?;
    let month = MONTHS.iter().position(|name| name == month)?;
    let month = u32::try_from(month).ok()? + 1;
    let year = i64::from(number(year, 4)?);
    let total = days_from_civil(year, month, day) * 86_400 + clock(time)?;
    let total = u64::try_from(total).ok()?;
    UNIX_EPOCH.checked_add(Duration::from_secs(total))
}

pub fn parse_retry_after(value: &str, now: SystemTime) -> Option<Duration> {
    let trimmed = value.trim();
    let wait = if !trimmed.is_empty() && trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        Duration::from_secs(trimmed.parse().unwrap_or(u64::MAX))
    } else {
        parse_http_date(trimmed)?
            .duration_since(now)
            .unwrap_or(Duration::ZERO)
    };
    Some(wait.min(MAX_RETRY_AFTER))
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
