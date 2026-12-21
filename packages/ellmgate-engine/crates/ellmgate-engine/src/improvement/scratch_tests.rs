use std::time::{Duration, SystemTime};

use super::*;

fn loop_folder(base: &std::path::Path, name: &str, age: Duration) -> std::path::PathBuf {
    let folder = base.join(name);
    std::fs::create_dir_all(folder.join("0/.git")).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(folder.join("0/a.txt"), "x").unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(folder.join("started"), "x").unwrap_or_else(|error| panic!("{error}"));
    std::fs::File::options()
        .write(true)
        .open(folder.join("started"))
        .and_then(|file| file.set_modified(SystemTime::now() - age))
        .unwrap_or_else(|error| panic!("{error}"));
    folder
}

#[test]
fn leftover_loop_folders_older_than_a_day_are_swept_and_newer_ones_kept() {
    let base = ellmgate_safe_remove::ScratchDir::new("ellmgate-loop-sweep")
        .unwrap_or_else(|error| panic!("{error}"));
    let old = loop_folder(
        base.path(),
        "loop-old",
        Duration::from_secs(3 * 24 * 60 * 60),
    );
    let fresh = loop_folder(base.path(), "loop-fresh", Duration::from_secs(60));
    assert_eq!(sweep_older_than(base.path(), LEFTOVER_AGE), 1);
    assert!(!old.exists());
    assert!(fresh.exists());
}
