use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::*;

pub(crate) struct OffsetScratch {
    root: PathBuf,
}

impl OffsetScratch {
    pub(crate) fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-test-clock-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(root.join("state")).expect("state folder");
        Self { root }
    }

    pub(crate) fn state(&self) -> PathBuf {
        self.root.join("state")
    }

    pub(crate) fn file(&self) -> PathBuf {
        self.state().join("clock-offset")
    }

    pub(crate) fn write(&self, contents: &str) -> PathBuf {
        let path = self.file();
        std::fs::write(&path, contents).expect("offset file");
        path
    }

    pub(crate) fn now_ms(&self) -> u64 {
        now_ms_with(Some(self.file().as_os_str()), &self.state())
    }

    fn outside(&self, contents: &str) -> PathBuf {
        let path = self.root.join("outside-offset");
        std::fs::write(&path, contents).expect("outside offset file");
        path
    }
}

impl Drop for OffsetScratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn reading(path: &Path, state: &Path) -> Reading {
    read(Some(path.as_os_str()), state)
}

#[test]
fn without_the_variable_there_is_no_offset() {
    let scratch = OffsetScratch::new("unset");
    assert_eq!(read(None, &scratch.state()), Reading::Unset);
    assert_eq!(read(Some(OsStr::new("")), &scratch.state()), Reading::Unset);
    assert_eq!(Reading::Unset.offset_ms(), 0);
}

#[test]
fn a_missing_file_means_no_offset() {
    let scratch = OffsetScratch::new("missing");
    let reading = reading(&scratch.file(), &scratch.state());
    assert_eq!(reading, Reading::Missing);
    assert_eq!(reading.offset_ms(), 0);
    let nested = scratch.state().join("not-yet").join("clock-offset");
    assert_eq!(
        read(Some(nested.as_os_str()), &scratch.state()),
        Reading::Missing
    );
}

#[test]
fn one_whole_number_of_milliseconds_is_the_offset_with_whitespace_allowed() {
    let scratch = OffsetScratch::new("valid");
    for (contents, expected) in [
        ("0", 0),
        ("86400000", 86_400_000),
        ("  \r\n 3600000 \n", 3_600_000),
        ("007", 7),
    ] {
        let path = scratch.write(contents);
        let reading = reading(&path, &scratch.state());
        assert_eq!(reading, Reading::Offset(expected), "{contents:?}");
        assert_eq!(reading.offset_ms(), expected, "{contents:?}");
    }
}

#[test]
fn malformed_content_means_no_offset() {
    let scratch = OffsetScratch::new("malformed");
    for contents in [
        "", "   ", "abc", "12.5", "1e3", "+5", "0x10", "5 6", "10ms", "\u{0661}",
    ] {
        let path = scratch.write(contents);
        let reading = reading(&path, &scratch.state());
        assert_eq!(reading, Reading::Malformed, "{contents:?}");
        assert_eq!(reading.offset_ms(), 0, "{contents:?}");
    }
}

#[test]
fn a_negative_offset_is_refused() {
    let scratch = OffsetScratch::new("negative");
    for contents in ["-1", "-86400000", " -0 "] {
        let path = scratch.write(contents);
        let reading = reading(&path, &scratch.state());
        assert_eq!(reading, Reading::Malformed, "{contents:?}");
        assert_eq!(reading.offset_ms(), 0, "{contents:?}");
    }
}

#[test]
fn a_huge_offset_is_held_at_the_cap() {
    let scratch = OffsetScratch::new("huge");
    let at_cap = scratch.write(&MAX_OFFSET_MS.to_string());
    assert_eq!(
        reading(&at_cap, &scratch.state()),
        Reading::Offset(MAX_OFFSET_MS)
    );
    for contents in [
        (MAX_OFFSET_MS + 1).to_string(),
        u64::MAX.to_string(),
        String::from("99999999999999999999999999999999"),
    ] {
        let path = scratch.write(&contents);
        let reading = reading(&path, &scratch.state());
        assert_eq!(reading, Reading::Capped, "{contents}");
        assert_eq!(reading.offset_ms(), MAX_OFFSET_MS, "{contents}");
    }
    assert_eq!(MAX_OFFSET_MS / 86_400_000, 3_652);
}

#[test]
fn a_file_outside_the_state_folder_is_refused() {
    let scratch = OffsetScratch::new("outside");
    let outside = scratch.outside("86400000");
    let reading = reading(&outside, &scratch.state());
    assert_eq!(reading, Reading::OutsideStateFolder);
    assert_eq!(reading.offset_ms(), 0);
    let climbing = scratch.state().join("..").join("outside-offset");
    assert_eq!(
        read(Some(climbing.as_os_str()), &scratch.state()),
        Reading::OutsideStateFolder
    );
    assert_eq!(
        read(Some(scratch.state().as_os_str()), &scratch.state()),
        Reading::OutsideStateFolder
    );
}

#[test]
fn a_missing_state_folder_refuses_every_file() {
    let scratch = OffsetScratch::new("no-state");
    let path = scratch.write("1000");
    let absent = scratch.state().join("absent");
    assert_eq!(reading(&path, &absent), Reading::OutsideStateFolder);
}

#[test]
fn a_file_inside_the_state_folder_is_accepted_at_any_depth() {
    let scratch = OffsetScratch::new("inside");
    let nested = scratch.state().join("harness");
    std::fs::create_dir_all(&nested).expect("nested folder");
    let path = nested.join("clock-offset");
    std::fs::write(&path, "1234").expect("nested offset file");
    assert_eq!(reading(&path, &scratch.state()), Reading::Offset(1234));
    let roundabout = scratch
        .state()
        .join("harness")
        .join("..")
        .join("harness")
        .join("clock-offset");
    assert_eq!(
        read(Some(roundabout.as_os_str()), &scratch.state()),
        Reading::Offset(1234)
    );
}

#[test]
fn a_folder_in_place_of_the_file_is_unreadable() {
    let scratch = OffsetScratch::new("unreadable");
    std::fs::create_dir_all(scratch.file()).expect("folder named like the file");
    let reading = reading(&scratch.file(), &scratch.state());
    assert_eq!(reading, Reading::Unreadable);
    assert_eq!(reading.offset_ms(), 0);
}

#[test]
fn the_file_is_read_again_on_every_clock_call() {
    let scratch = OffsetScratch::new("live");
    let hour = 3_600_000u64;
    scratch.write("0");
    let before = crate::clock::system_now_ms();
    let unshifted = scratch.now_ms();
    assert!(unshifted >= before && unshifted < before + hour);
    scratch.write(&(48 * hour).to_string());
    let shifted = scratch.now_ms();
    assert!(shifted >= before + 48 * hour, "{shifted} {before}");
    assert!(shifted < before + 49 * hour, "{shifted} {before}");
    std::fs::remove_file(scratch.file()).expect("remove offset file");
    let removed = scratch.now_ms();
    assert!(removed < before + hour, "{removed} {before}");
}

#[test]
fn the_variable_name_is_shared_with_the_console_and_gateway() {
    assert_eq!(OFFSET_FILE_ENV, "ELLMGATE_TEST_CLOCK_OFFSET_FILE");
}
