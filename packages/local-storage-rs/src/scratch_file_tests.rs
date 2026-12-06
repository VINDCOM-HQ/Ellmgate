use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-scratch-file-{name}-{}-{}",
        std::process::id(),
        crate::user_runtime::random_folder_name("").unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).expect("scratch folder");
    dir
}

#[test]
fn names_carry_128_random_bits_and_nothing_a_neighbour_can_predict() {
    let first = random_name("ellmgate-edit", "md").expect("name");
    let second = random_name("ellmgate-edit", "md").expect("name");
    assert_ne!(first, second);
    let random = first
        .strip_prefix("ellmgate-edit-")
        .and_then(|rest| rest.strip_suffix(".md"))
        .expect("stem and extension");
    assert_eq!(random.len(), 32);
    assert!(
        random
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    );
    assert_eq!(first.len(), "ellmgate-edit-".len() + 32 + ".md".len());
}

#[test]
fn name_parts_are_refused_when_they_could_leave_the_folder() {
    for stem in ["", "../x", "a/b", "a\\b", "a.b", "a b"] {
        assert!(random_name(stem, "md").is_err(), "{stem:?}");
    }
    assert!(random_name("ok", "../md").is_err());
}

#[test]
fn a_scratch_file_is_new_private_and_inside_its_folder() {
    let dir = scratch("create");
    let created = create_in(&dir, "ellmgate-clip", "png").expect("created");
    assert_eq!(created.path.parent(), Some(dir.as_path()));
    assert!(created.path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&created.path)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    drop(created);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_existing_file_at_the_name_is_never_opened_or_truncated() {
    let dir = scratch("existing");
    let planted = dir.join("planted.md");
    std::fs::write(&planted, "keep").expect("planted");
    assert!(create_new_private(&planted).is_err());
    assert_eq!(std::fs::read_to_string(&planted).expect("read"), "keep");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn a_planted_symbolic_link_is_refused_and_its_target_left_alone() {
    let dir = scratch("symlink");
    let target = dir.join("target");
    std::fs::write(&target, "victim").expect("target");
    let planted = dir.join("ellmgate-edit.md");
    std::os::unix::fs::symlink(&target, &planted).expect("symlink");
    assert!(create_new_private(&planted).is_err());
    assert_eq!(std::fs::read_to_string(&target).expect("read"), "victim");
    let dangling = dir.join("dangling.md");
    std::os::unix::fs::symlink(dir.join("missing"), &dangling).expect("dangling");
    assert!(create_new_private(&dangling).is_err());
    assert!(!dir.join("missing").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn run_folders_are_fresh_private_and_distinct() {
    let parent = scratch("runs").join("netproxy");
    let first = create_private_run_dir(&parent, "run").expect("first");
    let second = create_private_run_dir(&parent, "run").expect("second");
    assert_ne!(first, second);
    assert_eq!(first.parent(), Some(parent.as_path()));
    #[cfg(unix)]
    {
        assert!(crate::user_runtime::private_folder(&first).is_some());
        assert!(crate::user_runtime::private_folder(&parent).is_some());
    }
    assert!(create_new_private_dir(&first).is_err());
    let _ = std::fs::remove_dir_all(parent.parent().unwrap_or(&parent));
}

#[cfg(unix)]
#[test]
fn a_run_folder_never_reuses_a_planted_link() {
    let parent = scratch("run-link");
    let elsewhere = scratch("run-link-target");
    let planted = parent.join("run-planted");
    std::os::unix::fs::symlink(&elsewhere, &planted).expect("symlink");
    assert!(create_new_private_dir(&planted).is_err());
    let _ = std::fs::remove_dir_all(&parent);
    let _ = std::fs::remove_dir_all(&elsewhere);
}
