use ellmgate_engine_api::event_data::{UsageBlockedReason, UsageStatusChangedEvent};

const DEFAULT_REASON: &str = "Usage limit reached. Contact your administrator to continue.";
const MS_PER_MINUTE: u64 = 60_000;
const MINUTES_PER_DAY: u64 = 1_440;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UsageBlock {
    pub reason: Option<String>,
    pub until: Option<String>,
}

fn reason_text(reason: UsageBlockedReason) -> &'static str {
    match reason {
        UsageBlockedReason::AccountSuspended => {
            "Your account has been suspended by your organisation."
        }
        UsageBlockedReason::RegistrationRevoked => {
            "This device's registration was revoked. Ask your administrator to enrol it again."
        }
        UsageBlockedReason::LicenseNotActivated => {
            "This Ellmgate deployment has no active licence. Contact your administrator."
        }
        UsageBlockedReason::QuotaExceeded => DEFAULT_REASON,
    }
}

fn civil_date(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    } as u32;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

pub fn format_reset(timestamp_ms: u64) -> String {
    let minutes = timestamp_ms / MS_PER_MINUTE;
    let days = i64::try_from(minutes / MINUTES_PER_DAY).unwrap_or(i64::MAX / 2);
    let minute_of_day = minutes % MINUTES_PER_DAY;
    let (year, month, day) = civil_date(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02} UTC",
        minute_of_day / 60,
        minute_of_day % 60
    )
}

impl UsageBlock {
    fn new(reason: Option<UsageBlockedReason>, blocked_until: Option<u64>) -> Self {
        Self {
            reason: reason.map(|reason| reason_text(reason).to_string()),
            until: blocked_until.map(format_reset),
        }
    }

    pub fn from_status(status: &UsageStatusChangedEvent) -> Option<Self> {
        status.blocked.then(|| {
            Self::new(
                status.reason,
                status
                    .blocked_until
                    .map(ellmgate_engine_api::Timestamp::as_millis),
            )
        })
    }

    pub fn message(&self) -> String {
        let reason = self.reason.as_deref().unwrap_or(DEFAULT_REASON);
        match &self.until {
            Some(reset) => format!("{reason} Resets {reset}."),
            None => reason.to_string(),
        }
    }

    pub fn footer_label(&self) -> String {
        match &self.until {
            Some(reset) => format!("LIMIT REACHED · resets {reset}"),
            None => String::from("LIMIT REACHED"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AUG_30_2026_MS: u64 = 1_788_048_000_000;

    fn blocked(reason: Option<UsageBlockedReason>, blocked_until: Option<u64>) -> UsageBlock {
        UsageBlock::from_status(&UsageStatusChangedEvent {
            blocked: true,
            reason,
            blocked_until: blocked_until.map(ellmgate_engine_api::Timestamp::from_millis),
            license: None,
        })
        .unwrap_or_default()
    }

    #[test]
    fn reads_reason_and_reset_from_a_blocked_status() {
        let block = blocked(
            Some(UsageBlockedReason::QuotaExceeded),
            Some(AUG_30_2026_MS),
        );
        assert_eq!(
            block.message(),
            format!("{DEFAULT_REASON} Resets 2026-08-30 00:00 UTC.")
        );
        assert_eq!(
            block.footer_label(),
            "LIMIT REACHED · resets 2026-08-30 00:00 UTC"
        );
    }

    #[test]
    fn falls_back_to_a_generic_reason_without_reset() {
        let block = blocked(None, None);
        assert_eq!(block.message(), DEFAULT_REASON);
        assert_eq!(block.footer_label(), "LIMIT REACHED");
    }

    #[test]
    fn resets_render_as_utc_minutes() {
        assert_eq!(format_reset(0), "1970-01-01 00:00 UTC");
        assert_eq!(
            format_reset(AUG_30_2026_MS + 37_800_000),
            "2026-08-30 10:30 UTC"
        );
        assert_eq!(format_reset(951_782_400_000), "2000-02-29 00:00 UTC");
    }

    #[test]
    fn each_reason_shows_the_client_text() {
        let suspended = blocked(Some(UsageBlockedReason::AccountSuspended), None);
        assert_eq!(
            suspended.message(),
            "Your account has been suspended by your organisation."
        );
        let revoked = blocked(Some(UsageBlockedReason::RegistrationRevoked), None);
        assert!(revoked.message().contains("registration was revoked"));
        let unlicensed = blocked(Some(UsageBlockedReason::LicenseNotActivated), None);
        assert!(unlicensed.message().contains("no active licence"));
    }

    #[test]
    fn a_status_maps_to_a_block_only_when_blocked() {
        let status = |blocked: bool| UsageStatusChangedEvent {
            blocked,
            reason: Some(UsageBlockedReason::RegistrationRevoked),
            blocked_until: None,
            license: None,
        };
        assert_eq!(
            UsageBlock::from_status(&status(true)),
            Some(UsageBlock {
                reason: Some(String::from(
                    "This device's registration was revoked. Ask your administrator to enrol it again."
                )),
                until: None
            })
        );
        assert_eq!(UsageBlock::from_status(&status(false)), None);
    }
}
