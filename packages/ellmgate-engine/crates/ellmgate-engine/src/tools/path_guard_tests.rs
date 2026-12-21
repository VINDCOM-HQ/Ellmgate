use super::*;

fn scratch(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-path-guard-{label}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dunce::canonicalize(dir).unwrap()
}

#[cfg(windows)]
fn junction(link: &Path, target: &Path) {
    let cmd = crate::tools::trusted_program::shell_program("cmd.exe").unwrap();
    let made = std::process::Command::new(cmd)
        .args(["/D", "/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .unwrap();
    assert!(
        made.status.success(),
        "{}",
        String::from_utf8_lossy(&made.stdout)
    );
}

#[cfg(unix)]
fn link_dir(link: &Path, target: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[cfg(windows)]
fn link_dir(link: &Path, target: &Path) {
    junction(link, target);
}

#[test]
fn an_existing_path_resolves_to_its_canonical_form() {
    let root = scratch("existing");
    std::fs::create_dir_all(root.join("a")).unwrap();
    let messy = root.join("a").join(".").join("..").join("a");
    assert_eq!(resolve(&messy).unwrap(), root.join("a"));
}

#[test]
fn a_new_path_resolves_against_its_nearest_existing_ancestor() {
    let root = scratch("new-path");
    assert_eq!(
        resolve(&root.join("x").join("y").join("z.txt")).unwrap(),
        root.join("x").join("y").join("z.txt")
    );
}

#[test]
fn dot_dot_below_a_missing_location_is_refused() {
    let root = scratch("missing-dotdot");
    assert!(resolve(&root.join("nope").join("..").join("..").join("x")).is_err());
}

#[test]
fn a_relative_path_is_refused() {
    assert!(resolve(Path::new("relative/file.txt")).is_err());
}

#[test]
fn a_link_to_a_directory_outside_is_followed_to_its_real_target() {
    let root = scratch("link-dir");
    let outside = scratch("link-dir-outside");
    link_dir(&root.join("escape"), &outside);
    assert_eq!(
        resolve(&root.join("escape").join("new.txt")).unwrap(),
        outside.join("new.txt")
    );
    assert!(!is_inside(
        &resolve(&root.join("escape").join("f")).unwrap(),
        &[&root.to_string_lossy()]
    ));
}

#[test]
fn a_dangling_directory_link_is_followed_to_where_a_write_would_land() {
    let root = scratch("dangling-dir");
    let outside = scratch("dangling-dir-outside");
    let missing = outside.join("not-yet");
    link_dir(&root.join("escape"), &missing);
    let resolved = resolve(&root.join("escape").join("deep").join("file.txt")).unwrap();
    assert_eq!(resolved, missing.join("deep").join("file.txt"));
    assert!(!is_inside(&resolved, &[&root.to_string_lossy()]));
}

#[cfg(unix)]
#[test]
fn a_dangling_file_symlink_is_followed_to_its_target() {
    let root = scratch("dangling-file");
    let outside = scratch("dangling-file-outside");
    std::os::unix::fs::symlink(outside.join("planted.txt"), root.join("innocent.txt")).unwrap();
    assert_eq!(
        resolve(&root.join("innocent.txt")).unwrap(),
        outside.join("planted.txt")
    );
}

#[cfg(unix)]
#[test]
fn a_link_loop_is_refused() {
    let root = scratch("loop");
    std::os::unix::fs::symlink(root.join("b"), root.join("a")).unwrap();
    std::os::unix::fs::symlink(root.join("a"), root.join("b")).unwrap();
    assert!(resolve(&root.join("a").join("x")).is_err());
}

#[test]
fn writing_through_a_path_that_is_a_link_is_refused() {
    let root = scratch("write-link");
    let outside = scratch("write-link-outside");
    link_dir(&root.join("escape"), &outside);
    assert!(write_file(&root.join("escape"), b"x").is_err());
    let target = root.join("plain.txt");
    write_file(&target, b"first longer").unwrap();
    write_file(&target, b"second").unwrap();
    assert_eq!(read_to_string(&target).unwrap(), "second");
}

#[test]
fn a_non_canonical_path_is_refused_at_open_time() {
    let root = scratch("non-canonical");
    std::fs::create_dir_all(root.join("a")).unwrap();
    std::fs::write(root.join("a").join("f.txt"), "x").unwrap();
    assert!(read_file(&root.join("a").join("..").join("a").join("f.txt")).is_err());
    assert_eq!(read_file(&root.join("a").join("f.txt")).unwrap(), b"x");
}

#[test]
fn a_parent_swapped_for_a_link_after_the_check_is_refused_at_write_time() {
    let root = scratch("swap-parent");
    let outside = scratch("swap-parent-outside");
    std::fs::create_dir_all(root.join("a")).unwrap();
    let checked = resolve(&root.join("a").join("f.txt")).unwrap();
    std::fs::remove_dir(root.join("a")).unwrap();
    link_dir(&root.join("a"), &outside);
    assert!(write_file(&checked, b"x").is_err());
    assert!(!outside.join("f.txt").exists());
}

#[cfg(unix)]
#[test]
fn writing_to_a_file_symlink_never_touches_its_target() {
    let root = scratch("file-link");
    let outside = scratch("file-link-outside");
    std::fs::write(outside.join("t.txt"), "keep").unwrap();
    std::os::unix::fs::symlink(outside.join("t.txt"), root.join("l.txt")).unwrap();
    assert!(write_file(&root.join("l.txt"), b"overwritten").is_err());
    assert_eq!(
        std::fs::read_to_string(outside.join("t.txt")).unwrap(),
        "keep"
    );
}

#[test]
fn reparse_tags_for_cloud_and_dedup_data_are_allowed_but_links_are_not() {
    for data_only in [0x9000_001Au32, 0x9000_101A, 0x8000_0013, 0x8000_0017] {
        assert!(reparse_tag_is_data_only(data_only), "{data_only:#x}");
    }
    for link in [0xA000_000Cu32, 0xA000_0003, 0x8000_001B, 0xA000_001D] {
        assert!(!reparse_tag_is_data_only(link), "{link:#x}");
    }
}

#[test]
fn a_file_with_another_hard_link_is_never_written() {
    let root = scratch("hardlink");
    let outside = scratch("hardlink-outside");
    std::fs::write(outside.join("target.txt"), "keep").unwrap();
    std::fs::hard_link(outside.join("target.txt"), root.join("alias.txt")).unwrap();
    assert!(write_file(&root.join("alias.txt"), b"overwritten").is_err());
    assert_eq!(
        std::fs::read_to_string(outside.join("target.txt")).unwrap(),
        "keep"
    );
}

#[test]
fn writes_are_atomic_replacements_that_leave_no_temporary_files() {
    let root = scratch("atomic");
    let target = root.join("file.txt");
    write_file(&target, b"a much longer first version").unwrap();
    write_file(&target, b"short").unwrap();
    assert_eq!(read_to_string(&target).unwrap(), "short");
    let names: Vec<String> = std::fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec![String::from("file.txt")]);
}

#[test]
fn nested_directories_are_created_and_a_linked_ancestor_is_refused() {
    let root = scratch("create-dirs");
    let outside = scratch("create-dirs-outside");
    create_dirs(&root.join("a").join("b").join("c")).unwrap();
    assert!(root.join("a").join("b").join("c").is_dir());
    link_dir(&root.join("escape"), &outside);
    assert!(
        create_dirs(&root.join("escape").join("new")).is_err() || !outside.join("new").exists()
    );
}

#[test]
fn removing_a_file_works_and_a_link_is_refused() {
    let root = scratch("remove");
    let outside = scratch("remove-outside");
    std::fs::write(root.join("gone.txt"), "x").unwrap();
    remove_file(&root.join("gone.txt")).unwrap();
    assert!(!root.join("gone.txt").exists());
    link_dir(&root.join("escape"), &outside);
    assert!(remove_file(&root.join("escape")).is_err());
    assert!(outside.is_dir());
}

#[cfg(windows)]
#[test]
fn a_new_file_under_a_differently_cased_parent_resolves_to_the_real_spelling() {
    let root = scratch("case");
    std::fs::create_dir_all(root.join("Mixed")).unwrap();
    let resolved = resolve(&root.join("MIXED").join("new.txt")).unwrap();
    assert_eq!(resolved, root.join("Mixed").join("new.txt"));
    write_file(&resolved, b"ok").unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join("Mixed").join("new.txt")).unwrap(),
        "ok"
    );
}

#[cfg(windows)]
fn verbatim(path: &Path) -> PathBuf {
    PathBuf::from(format!(r"\\?\{}", path.display()))
}

#[cfg(windows)]
#[test]
fn a_verbatim_spelling_of_a_real_location_is_written_read_and_removed() {
    let root = scratch("verbatim");
    let target = verbatim(&root).join("file.txt");
    write_file(&target, b"first").unwrap();
    write_file(&target, b"second").unwrap();
    assert_eq!(read_file(&target).unwrap(), b"second");
    assert_eq!(
        std::fs::read_to_string(root.join("file.txt")).unwrap(),
        "second"
    );
    create_dirs(&verbatim(&root).join("nested").join("deeper")).unwrap();
    assert!(root.join("nested").join("deeper").is_dir());
    remove_file(&target).unwrap();
    assert!(!root.join("file.txt").exists());
}

#[cfg(windows)]
#[test]
fn a_verbatim_spelling_that_is_not_canonical_is_still_refused() {
    let root = scratch("verbatim-dotted");
    std::fs::create_dir_all(root.join("a")).unwrap();
    std::fs::write(root.join("a").join("f.txt"), "x").unwrap();
    let dotted = PathBuf::from(format!(r"\\?\{}\a\..\a\f.txt", root.display()));
    assert!(dotted.to_string_lossy().contains(r"\..\"));
    assert!(read_file(&dotted).is_err());
    assert!(write_file(&dotted, b"y").is_err());
    assert_eq!(
        std::fs::read_to_string(root.join("a").join("f.txt")).unwrap(),
        "x"
    );
}

#[cfg(unix)]
#[test]
fn reading_a_fifo_fails_fast_instead_of_hanging() {
    let root = scratch("fifo");
    let fifo = root.join("pipe");
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());
    assert!(read_file(&fifo).is_err());
    assert!(write_file(&fifo, b"x").is_err());
}

#[cfg(windows)]
#[test]
fn while_a_write_holds_its_parent_neither_the_parent_nor_an_ancestor_can_be_swapped() {
    let root = scratch("held-parent");
    let parent = root.join("outer").join("inner");
    std::fs::create_dir_all(&parent).unwrap();
    let held = platform::open_parent(&parent).unwrap();
    assert!(std::fs::rename(&parent, root.join("moved-inner")).is_err());
    assert!(std::fs::rename(root.join("outer"), root.join("moved-outer")).is_err());
    drop(held);
    assert!(std::fs::rename(root.join("outer"), root.join("moved-outer")).is_ok());
}

#[test]
fn a_parent_swapped_back_and_forth_during_reads_never_yields_the_outside_file() {
    let root = scratch("race");
    let outside = scratch("race-outside");
    std::fs::write(outside.join("f.txt"), "OUTSIDE").unwrap();
    let real = root.join("a");
    let parked = root.join("a-parked");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::write(real.join("f.txt"), "INSIDE").unwrap();
    let target = resolve(&real.join("f.txt")).unwrap();
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let swaps = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let swapper = {
        let (stop, swaps, real, parked, outside) = (
            stop.clone(),
            swaps.clone(),
            real.clone(),
            parked.clone(),
            outside.clone(),
        );
        std::thread::spawn(move || {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                if std::fs::rename(&real, &parked).is_ok() {
                    link_dir(&real, &outside);
                    swaps.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let _ = std::fs::remove_dir(&real);
                    let _ = std::fs::remove_file(&real);
                    let _ = std::fs::rename(&parked, &real);
                }
            }
        })
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let mut reads = 0usize;
    while swaps.load(std::sync::atomic::Ordering::Relaxed) < 15
        && std::time::Instant::now() < deadline
    {
        if let Ok(contents) = read_file(&target) {
            assert_eq!(contents, b"INSIDE");
        }
        reads += 1;
    }
    assert!(
        swaps.load(std::sync::atomic::Ordering::Relaxed) >= 15,
        "only {reads} reads happened"
    );
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let _ = swapper.join();
}
