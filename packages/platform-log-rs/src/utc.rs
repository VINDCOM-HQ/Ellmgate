use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(crate) const SECONDS_PER_DAY: u64 = 86_400;

pub(crate) fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let month = i64::from(month);
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

pub(crate) fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (
        year,
        u32::try_from(month).unwrap_or(1),
        u32::try_from(day).unwrap_or(1),
    )
}

pub(crate) fn epoch_seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

pub(crate) fn epoch_day(time: SystemTime) -> u64 {
    epoch_seconds(time) / SECONDS_PER_DAY
}

pub(crate) fn file_stamp(time: SystemTime) -> String {
    let elapsed = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let seconds = elapsed.as_secs();
    let days = i64::try_from(seconds / SECONDS_PER_DAY).unwrap_or_default();
    let (year, month, day) = civil_from_days(days);
    let in_day = seconds % SECONDS_PER_DAY;
    format!(
        "{year:04}{month:02}{day:02}-{:02}{:02}{:02}-{:03}",
        in_day / 3600,
        (in_day / 60) % 60,
        in_day % 60,
        elapsed.subsec_millis()
    )
}

fn digits(text: &str) -> Option<u32> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn fraction_nanos(fraction: &str) -> Option<u32> {
    if fraction.is_empty() || fraction.len() > 9 {
        return None;
    }
    let value = digits(fraction)?;
    let scale = 10u32.checked_pow(u32::try_from(9 - fraction.len()).ok()?)?;
    value.checked_mul(scale)
}

pub fn parse_utc_timestamp(text: &str) -> Option<SystemTime> {
    let body = text.strip_suffix('Z')?;
    let (date, time) = body.split_once('T')?;
    let mut date_parts = date.split('-');
    let (year, month, day) = (
        date_parts.next().filter(|part| part.len() == 4)?,
        date_parts.next().filter(|part| part.len() == 2)?,
        date_parts.next().filter(|part| part.len() == 2)?,
    );
    if date_parts.next().is_some() {
        return None;
    }
    let (clock, fraction) = match time.split_once('.') {
        Some((clock, fraction)) => (clock, Some(fraction)),
        None => (time, None),
    };
    let mut clock_parts = clock.split(':');
    let (hour, minute, second) = (
        clock_parts.next().filter(|part| part.len() == 2)?,
        clock_parts.next().filter(|part| part.len() == 2)?,
        clock_parts.next().filter(|part| part.len() == 2)?,
    );
    if clock_parts.next().is_some() {
        return None;
    }
    let (year, month, day) = (digits(year)?, digits(month)?, digits(day)?);
    let (hour, minute, second) = (digits(hour)?, digits(minute)?, digits(second)?);
    let nanos = fraction.map_or(Some(0), fraction_nanos)?;
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => return None,
    };
    if day == 0 || day > days_in_month || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let days = u64::try_from(days_from_civil(i64::from(year), month, day)).ok()?;
    let seconds = days * SECONDS_PER_DAY
        + u64::from(hour) * 3600
        + u64::from(minute) * 60
        + u64::from(second);
    UNIX_EPOCH.checked_add(Duration::new(seconds, nanos))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates_round_trip_through_days() {
        for (year, month, day) in [(1970, 1, 1), (2000, 2, 29), (2026, 12, 5), (2100, 3, 1)] {
            let days = days_from_civil(year, month, day);
            assert_eq!(civil_from_days(days), (year, month, day));
        }
        assert_eq!(days_from_civil(1970, 1, 1), 0);
    }

    #[test]
    fn a_console_timestamp_parses_to_its_instant() {
        let parsed = parse_utc_timestamp("2030-01-01T00:00:00.000Z");
        assert_eq!(
            parsed.map(epoch_seconds),
            Some(u64::try_from(days_from_civil(2030, 1, 1)).unwrap_or_default() * 86_400)
        );
        let with_fraction = parse_utc_timestamp("1970-01-01T00:00:01.5Z");
        assert_eq!(
            with_fraction.and_then(|time| time.duration_since(UNIX_EPOCH).ok()),
            Some(Duration::from_millis(1500))
        );
    }

    #[test]
    fn anything_but_a_utc_timestamp_is_refused() {
        for text in [
            "",
            "2030-01-01",
            "2030-01-01T00:00:00",
            "2030-01-01T00:00:00+01:00",
            "2030-02-30T00:00:00Z",
            "2030-13-01T00:00:00Z",
            "2030-01-01T24:00:00Z",
            "2030-01-01T00:00:00.Z",
            "2030-01-01T00:00:00.1234567890Z",
            "+030-01-01T00:00:00Z",
            "2030-01-01T00:00:00Z ",
        ] {
            assert_eq!(parse_utc_timestamp(text), None, "{text}");
        }
    }

    #[test]
    fn file_stamps_sort_by_time() {
        let earlier = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let later = earlier + Duration::from_millis(1);
        assert!(file_stamp(earlier) < file_stamp(later));
        assert_eq!(file_stamp(UNIX_EPOCH), "19700101-000000-000");
    }
}
