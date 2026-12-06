use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tracing_subscriber::fmt::MakeWriter;

use super::*;

static NEXT: AtomicU64 = AtomicU64::new(0);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-roller-{name}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        Self(dir)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn small() -> Retention {
    Retention {
        max_file_bytes: 64,
        max_rotated_files: 3,
        max_age: MAX_AGE,
    }
}

#[test]
fn the_defaults_cap_a_service_at_ten_files_of_ten_mebibytes_for_fourteen_days() {
    let retention = Retention::default();
    assert_eq!(retention.max_file_bytes, 10 * 1024 * 1024);
    assert_eq!(retention.max_rotated_files, 10);
    assert_eq!(retention.max_age, Duration::from_secs(14 * 86_400));
}

#[test]
fn a_full_file_rolls_and_only_the_newest_rotated_files_stay() -> io::Result<()> {
    let scratch = ScratchDir::new("size");
    let roller = SizedRoller::open(&scratch.0, "svc.log", small())?;
    for line in 0..40 {
        roller
            .make_writer()
            .write_all(format!("line {line:04} padding padding\n").as_bytes())?;
    }
    let names = names(&scratch.0);
    assert!(names.contains(&"svc.log".to_string()), "{names:?}");
    let rotated = names
        .iter()
        .filter(|name| name.starts_with("svc.log."))
        .count();
    assert!(rotated <= 3, "{names:?}");
    assert!(rotated >= 1, "{names:?}");
    for name in &names {
        let size = fs::metadata(scratch.0.join(name))?.len();
        assert!(size <= 64, "{name} is {size} bytes");
    }
    let active = fs::read_to_string(roller.active_path())?;
    assert!(active.contains("line 0039"), "{active}");
    Ok(())
}

#[test]
fn a_record_larger_than_the_cap_still_lands_in_its_own_file() -> io::Result<()> {
    let scratch = ScratchDir::new("large");
    let roller = SizedRoller::open(&scratch.0, "svc.log", small())?;
    roller.make_writer().write_all(b"short\n")?;
    roller.make_writer().write_all(&[b'x'; 200])?;
    let active = fs::read(roller.active_path())?;
    assert_eq!(active.len(), 200);
    Ok(())
}

#[test]
fn opening_prunes_old_daily_files_beyond_the_count() -> io::Result<()> {
    let scratch = ScratchDir::new("prune");
    fs::create_dir_all(&scratch.0)?;
    for day in 1..=20 {
        fs::write(scratch.0.join(format!("svc.log.2026-01-{day:02}")), b"old")?;
    }
    fs::write(scratch.0.join("other.log.2026-01-01"), b"keep")?;
    let _roller = SizedRoller::open(&scratch.0, "svc.log", small())?;
    let names = names(&scratch.0);
    let rotated = names
        .iter()
        .filter(|name| name.starts_with("svc.log."))
        .count();
    assert!(rotated <= 3, "{names:?}");
    assert!(names.contains(&"other.log.2026-01-01".to_string()));
    Ok(())
}

#[test]
fn files_past_the_age_limit_are_removed() -> io::Result<()> {
    let scratch = ScratchDir::new("age");
    fs::create_dir_all(&scratch.0)?;
    fs::write(scratch.0.join("svc.log.20200101-000000-000"), b"ancient")?;
    let retention = Retention {
        max_age: Duration::ZERO,
        ..small()
    };
    std::thread::sleep(Duration::from_millis(20));
    let _roller = SizedRoller::open(&scratch.0, "svc.log", retention)?;
    assert_eq!(names(&scratch.0), vec!["svc.log".to_string()]);
    Ok(())
}

#[cfg(unix)]
#[test]
fn the_active_file_is_private_to_its_owner() -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let scratch = ScratchDir::new("mode");
    let roller = SizedRoller::open(&scratch.0, "svc.log", small())?;
    let mode = fs::metadata(roller.active_path())?.permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    Ok(())
}

#[test]
fn moving_a_log_never_replaces_a_file_another_process_already_rotated() {
    let scratch = ScratchDir::new("no-replace");
    fs::create_dir_all(&scratch.0).unwrap();
    let active = scratch.0.join("svc.log");
    let taken = scratch.0.join("svc.log.20261205-080000-000");
    fs::write(&active, "new lines").unwrap();
    fs::write(&taken, "rotated by another process").unwrap();
    let refused = move_without_replacing(&active, &taken).unwrap_err();
    assert_eq!(refused.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(
        fs::read_to_string(&taken).unwrap(),
        "rotated by another process"
    );
    assert_eq!(fs::read_to_string(&active).unwrap(), "new lines");
    let free = scratch.0.join("svc.log.20261205-080000-000.1");
    move_without_replacing(&active, &free).unwrap();
    assert!(!active.exists());
    assert_eq!(fs::read_to_string(&free).unwrap(), "new lines");
}

#[test]
fn a_rotation_racing_another_process_picks_the_next_free_name() {
    let scratch = ScratchDir::new("race");
    fs::create_dir_all(&scratch.0).unwrap();
    let roller = SizedRoller::open(&scratch.0, "svc.log", Retention::default()).unwrap();
    fs::write(roller.active_path(), "mine").unwrap();
    let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_796_457_600);
    let base = scratch.0.join(format!("svc.log.{}", utc::file_stamp(now)));
    fs::write(&base, "theirs").unwrap();
    roller.rotate_existing(now);
    assert_eq!(fs::read_to_string(&base).unwrap(), "theirs");
    assert_eq!(
        fs::read_to_string(PathBuf::from(format!("{}.1", base.display()))).unwrap(),
        "mine"
    );
}
