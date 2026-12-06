use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Utc};

#[cfg(all(feature = "test-clock", not(debug_assertions), not(test)))]
compile_error!(
    "the test-clock feature lets a file move the gateway clock and must never be built into a release binary"
);

#[cfg(feature = "test-clock")]
pub mod test_clock {
    use std::ffi::OsStr;
    use std::io::ErrorKind;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU8, Ordering};
    use std::time::{Duration, SystemTime};

    pub const OFFSET_FILE_ENV: &str = "ELLMGATE_TEST_CLOCK_OFFSET_FILE";

    pub const MAX_OFFSET_MS: u64 = 3_652 * 86_400_000;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Reading {
        Unset,
        Missing,
        Offset(u64),
        Capped,
        Malformed,
        Unreadable,
        OutsideStateFolder,
    }

    impl Reading {
        #[must_use]
        pub fn offset_ms(self) -> u64 {
            match self {
                Self::Offset(offset) => offset,
                Self::Capped => MAX_OFFSET_MS,
                Self::Unset
                | Self::Missing
                | Self::Malformed
                | Self::Unreadable
                | Self::OutsideStateFolder => 0,
            }
        }

        const fn code(self) -> u8 {
            match self {
                Self::Unset => 1,
                Self::Missing => 2,
                Self::Offset(_) => 3,
                Self::Capped => 4,
                Self::Malformed => 5,
                Self::Unreadable => 6,
                Self::OutsideStateFolder => 7,
            }
        }
    }

    static LAST_REPORTED: AtomicU8 = AtomicU8::new(0);

    fn parsed(text: &str) -> Reading {
        match text.trim().parse::<u64>() {
            Ok(offset) if offset > MAX_OFFSET_MS => Reading::Capped,
            Ok(offset) => Reading::Offset(offset),
            Err(_) => Reading::Malformed,
        }
    }

    #[must_use]
    pub fn read(configured: Option<&OsStr>, state_dir: Option<&Path>) -> Reading {
        let Some(configured) = configured.filter(|value| !value.is_empty()) else {
            return Reading::Unset;
        };
        let Some(root) = state_dir.and_then(|dir| std::fs::canonicalize(dir).ok()) else {
            return Reading::OutsideStateFolder;
        };
        let Some(file) = resolve(Path::new(configured)) else {
            return Reading::Missing;
        };
        if file == root || !file.starts_with(&root) {
            return Reading::OutsideStateFolder;
        }
        match std::fs::read_to_string(&file) {
            Ok(text) => parsed(&text),
            Err(error) if error.kind() == ErrorKind::NotFound => Reading::Missing,
            Err(_) => Reading::Unreadable,
        }
    }

    fn resolve(candidate: &Path) -> Option<PathBuf> {
        if let Ok(found) = std::fs::canonicalize(candidate) {
            return Some(found);
        }
        let name = candidate.file_name()?;
        let parent = candidate
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        std::fs::canonicalize(parent)
            .ok()
            .map(|parent| parent.join(name))
    }

    fn report(reading: Reading) {
        if LAST_REPORTED.swap(reading.code(), Ordering::SeqCst) == reading.code() {
            return;
        }
        match reading {
            Reading::Offset(offset) => tracing::warn!(
                event = "test_clock_offset",
                offset_ms = offset,
                "the gateway test clock is moved; this build must never serve real traffic"
            ),
            Reading::Capped => tracing::warn!(
                event = "test_clock_offset",
                offset_ms = MAX_OFFSET_MS,
                "the gateway test clock offset is above its cap and was held at the cap"
            ),
            Reading::OutsideStateFolder => tracing::warn!(
                event = "test_clock_offset_ignored",
                variable = OFFSET_FILE_ENV,
                "the gateway test clock offset file is not inside the folder the gateway started in, so the clock is not moved"
            ),
            Reading::Malformed | Reading::Unreadable => tracing::warn!(
                event = "test_clock_offset_ignored",
                "the gateway test clock offset file could not be read as whole milliseconds, so the clock is not moved"
            ),
            Reading::Unset | Reading::Missing => {}
        }
    }

    #[must_use]
    pub fn offset_ms() -> u64 {
        let state_dir = std::env::current_dir().ok();
        let reading = read(
            std::env::var_os(OFFSET_FILE_ENV).as_deref(),
            state_dir.as_deref(),
        );
        report(reading);
        reading.offset_ms()
    }

    pub(super) fn shifted(now: SystemTime, offset_ms: u64) -> SystemTime {
        now.checked_add(Duration::from_millis(offset_ms))
            .unwrap_or(now)
    }
}

#[cfg(feature = "test-clock")]
fn read() -> SystemTime {
    test_clock::shifted(SystemTime::now(), test_clock::offset_ms())
}

#[cfg(not(feature = "test-clock"))]
fn read() -> SystemTime {
    SystemTime::now()
}

#[must_use]
pub fn system_time() -> SystemTime {
    read()
}

#[must_use]
pub fn now() -> DateTime<Utc> {
    DateTime::<Utc>::from(read())
}

#[must_use]
pub fn unix_now() -> u64 {
    read()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

#[must_use]
pub fn unix_now_i64() -> i64 {
    i64::try_from(unix_now()).unwrap_or(i64::MAX)
}

pub mod wall {
    use chrono::{DateTime, Utc};

    #[must_use]
    pub fn now() -> DateTime<Utc> {
        Utc::now()
    }
}

#[cfg(test)]
#[path = "clock_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "../build_guard.rs"]
mod build_guard;

#[cfg(test)]
#[path = "build_guard_tests.rs"]
mod build_guard_tests;
