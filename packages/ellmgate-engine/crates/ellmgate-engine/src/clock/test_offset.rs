use std::ffi::OsStr;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};

pub(crate) const OFFSET_FILE_ENV: &str = "ELLMGATE_TEST_CLOCK_OFFSET_FILE";

pub(crate) const MAX_OFFSET_MS: u64 = 3_652 * 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reading {
    Unset,
    Missing,
    Offset(u64),
    Capped,
    Malformed,
    Unreadable,
    OutsideStateFolder,
}

impl Reading {
    pub(crate) fn offset_ms(self) -> u64 {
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

    fn report_code(self) -> u8 {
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

pub(crate) fn current_offset_ms() -> u64 {
    offset_ms(
        std::env::var_os(OFFSET_FILE_ENV).as_deref(),
        &crate::config::state_dir(),
    )
}

#[cfg(test)]
pub(crate) fn now_ms_with(configured: Option<&OsStr>, state_dir: &Path) -> u64 {
    super::system_now_ms().saturating_add(offset_ms(configured, state_dir))
}

fn offset_ms(configured: Option<&OsStr>, state_dir: &Path) -> u64 {
    let reading = read(configured, state_dir);
    report(reading);
    reading.offset_ms()
}

pub(crate) fn read(configured: Option<&OsStr>, state_dir: &Path) -> Reading {
    let Some(configured) = configured.filter(|value| !value.is_empty()) else {
        return Reading::Unset;
    };
    let Ok(root) = dunce::canonicalize(state_dir) else {
        return Reading::OutsideStateFolder;
    };
    let Some(file) = resolve(Path::new(configured)) else {
        return Reading::Missing;
    };
    if file == root || !file.starts_with(&root) {
        return Reading::OutsideStateFolder;
    }
    match std::fs::read_to_string(&file) {
        Ok(text) => parse(&text),
        Err(error) if error.kind() == ErrorKind::NotFound => Reading::Missing,
        Err(_) => Reading::Unreadable,
    }
}

fn resolve(candidate: &Path) -> Option<PathBuf> {
    if let Ok(found) = dunce::canonicalize(candidate) {
        return Some(found);
    }
    let name = candidate.file_name()?;
    let parent = candidate
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    dunce::canonicalize(parent)
        .ok()
        .map(|parent| parent.join(name))
}

pub(crate) fn parse(text: &str) -> Reading {
    let digits = text.trim();
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return Reading::Malformed;
    }
    let offset = digits.parse::<u64>().unwrap_or(u64::MAX);
    if offset > MAX_OFFSET_MS {
        Reading::Capped
    } else {
        Reading::Offset(offset)
    }
}

fn report(reading: Reading) {
    let code = reading.report_code();
    if LAST_REPORTED.swap(code, Ordering::Relaxed) == code {
        return;
    }
    match reading {
        Reading::OutsideStateFolder => tracing::warn!(
            variable = OFFSET_FILE_ENV,
            "the test clock offset file is not inside the engine state folder; the engine clock is not moved"
        ),
        Reading::Malformed => tracing::warn!(
            variable = OFFSET_FILE_ENV,
            "the test clock offset file does not hold one non-negative whole number of milliseconds; the engine clock is not moved"
        ),
        Reading::Unreadable => tracing::warn!(
            variable = OFFSET_FILE_ENV,
            "the test clock offset file cannot be read; the engine clock is not moved"
        ),
        Reading::Capped => tracing::warn!(
            variable = OFFSET_FILE_ENV,
            max_offset_ms = MAX_OFFSET_MS,
            "the test clock offset is above the cap; the cap is used instead"
        ),
        Reading::Offset(offset) => tracing::info!(
            variable = OFFSET_FILE_ENV,
            offset_ms = offset,
            "the test clock offset file is in use"
        ),
        Reading::Unset | Reading::Missing => {}
    }
}

#[cfg(test)]
#[path = "test_offset_tests.rs"]
pub(crate) mod tests;
