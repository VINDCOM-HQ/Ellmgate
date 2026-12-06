use super::*;

fn system_seconds() -> i64 {
    i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs()),
    )
    .unwrap_or(i64::MAX)
}

#[test]
fn the_clock_reads_seconds_since_the_epoch() {
    let now = unix_now();
    assert!(now > 1_700_000_000);
    assert!(unix_now_i64() >= i64::try_from(now).unwrap_or(i64::MAX));
}

#[test]
fn the_wall_clock_is_the_system_clock() {
    assert!((wall::now().timestamp() - system_seconds()).abs() <= 1);
}

#[cfg(not(feature = "test-clock"))]
#[test]
fn without_the_test_clock_the_clock_is_the_system_clock() {
    assert!((unix_now_i64() - system_seconds()).abs() <= 1);
    assert!((now().timestamp() - system_seconds()).abs() <= 1);
    let system = system_time()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    assert!((i64::try_from(system).unwrap_or(0) - system_seconds()).abs() <= 1);
}

#[cfg(feature = "test-clock")]
mod moved {
    use std::path::PathBuf;

    use super::test_clock::{MAX_OFFSET_MS, Reading, read, shifted};

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "gateway-test-clock-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&dir).expect("scratch folder");
            Self(dir)
        }

        fn file(&self, content: Option<&str>) -> PathBuf {
            let path = self.0.join("offset-ms");
            if let Some(content) = content {
                std::fs::write(&path, content).expect("offset file");
            }
            path
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _removed = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn an_offset_file_moves_the_clock_by_whole_milliseconds() {
        let scratch = Scratch::new();
        let path = scratch.file(Some(" 86400000\n"));
        assert_eq!(
            read(Some(path.as_os_str()), Some(&scratch.0)),
            Reading::Offset(86_400_000)
        );
        assert_eq!(Reading::Offset(86_400_000).offset_ms(), 86_400_000);
    }

    #[test]
    fn no_file_or_no_setting_leaves_the_clock_alone() {
        let scratch = Scratch::new();
        let path = scratch.file(None);
        assert_eq!(
            read(Some(path.as_os_str()), Some(&scratch.0)),
            Reading::Missing
        );
        assert_eq!(read(None, Some(&scratch.0)), Reading::Unset);
        assert_eq!(
            read(Some(std::ffi::OsStr::new("")), Some(&scratch.0)),
            Reading::Unset
        );
        assert_eq!(Reading::Missing.offset_ms(), 0);
        assert_eq!(Reading::Unset.offset_ms(), 0);
    }

    #[test]
    fn a_malformed_or_negative_offset_never_moves_the_clock() {
        let scratch = Scratch::new();
        for content in ["-5", "soon", "1.5", "", "12 34"] {
            let path = scratch.file(Some(content));
            assert_eq!(
                read(Some(path.as_os_str()), Some(&scratch.0)),
                Reading::Malformed,
                "{content:?}"
            );
            assert_eq!(Reading::Malformed.offset_ms(), 0);
        }
    }

    #[test]
    fn an_offset_above_ten_years_is_held_at_the_cap() {
        let scratch = Scratch::new();
        let path = scratch.file(Some(&(MAX_OFFSET_MS + 1).to_string()));
        assert_eq!(
            read(Some(path.as_os_str()), Some(&scratch.0)),
            Reading::Capped
        );
        assert_eq!(Reading::Capped.offset_ms(), MAX_OFFSET_MS);
    }

    #[test]
    fn an_offset_file_outside_the_state_folder_never_moves_the_clock() {
        let state = Scratch::new();
        let elsewhere = Scratch::new();
        let path = elsewhere.file(Some("86400000"));
        assert_eq!(
            read(Some(path.as_os_str()), Some(&state.0)),
            Reading::OutsideStateFolder
        );
        assert_eq!(Reading::OutsideStateFolder.offset_ms(), 0);
    }

    #[test]
    fn a_path_that_climbs_out_of_the_state_folder_is_refused() {
        let state = Scratch::new();
        let elsewhere = Scratch::new();
        let _written = elsewhere.file(Some("86400000"));
        let climbing = state
            .0
            .join("..")
            .join(elsewhere.0.file_name().unwrap_or_default())
            .join("offset-ms");
        assert_eq!(
            read(Some(climbing.as_os_str()), Some(&state.0)),
            Reading::OutsideStateFolder
        );
    }

    #[test]
    fn the_state_folder_itself_or_no_state_folder_is_refused() {
        let state = Scratch::new();
        let _written = state.file(Some("86400000"));
        assert_eq!(
            read(Some(state.0.as_os_str()), Some(&state.0)),
            Reading::OutsideStateFolder
        );
        let path = state.file(None);
        assert_eq!(
            read(Some(path.as_os_str()), None),
            Reading::OutsideStateFolder
        );
        let gone = state.0.join("missing-folder");
        assert_eq!(
            read(Some(path.as_os_str()), Some(&gone)),
            Reading::OutsideStateFolder
        );
    }

    #[test]
    fn the_offset_is_added_to_the_system_clock() {
        let base = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000);
        assert_eq!(
            shifted(base, 7_200_000),
            base + std::time::Duration::from_secs(7_200)
        );
        assert_eq!(shifted(base, 0), base);
    }
}
