use std::path::{Path, PathBuf};

use super::*;
use crate::refusal::{Refusal, refusal_of};
use crate::test_support::{WorkingDirectory, link_dir, plant, serial, unlink_dir};

fn canonical_temp() -> PathBuf {
    std::fs::canonicalize(std::env::temp_dir()).expect("canonical temp dir")
}

fn refused(result: std::io::Result<()>) -> Refusal {
    let error = result.expect_err("removal must be refused");
    refusal_of(&error).unwrap_or_else(|| panic!("not a refusal: {error}"))
}

#[test]
fn a_scratch_dir_is_created_directly_under_the_canonical_temp_dir_with_a_marker() {
    let _serial = serial();
    let scratch = ScratchDir::new("create").expect("scratch");
    assert_eq!(scratch.path().parent(), Some(canonical_temp().as_path()));
    let name = scratch.path().file_name().expect("name").to_string_lossy();
    assert!(name.starts_with("create-"), "{name}");
    assert!(scratch.token().len() >= 32);
    let marker = std::fs::read_to_string(scratch.path().join(SCRATCH_MARKER_FILE)).expect("marker");
    assert_eq!(marker, scratch.token());
}

#[test]
fn two_scratch_dirs_never_share_a_path_or_token() {
    let _serial = serial();
    let first = ScratchDir::new("unique").expect("first");
    let second = ScratchDir::new("unique").expect("second");
    assert_ne!(first.path(), second.path());
    assert_ne!(first.token(), second.token());
}

#[test]
fn dropping_a_scratch_dir_removes_it() {
    let _serial = serial();
    let scratch = ScratchDir::new("drop").expect("scratch");
    let path = scratch.path().to_path_buf();
    std::fs::create_dir_all(path.join("nested")).expect("nested");
    drop(scratch);
    assert!(!path.exists());
}

#[test]
fn an_explicit_remove_deletes_the_scratch_dir() {
    let _serial = serial();
    let scratch = ScratchDir::new("explicit").expect("scratch");
    let path = scratch.path().to_path_buf();
    scratch.remove().expect("remove");
    assert!(!path.exists());
}

#[test]
fn removing_an_already_missing_scratch_dir_is_not_an_error() {
    let _serial = serial();
    let scratch = ScratchDir::new("missing").expect("scratch");
    let (path, token) = (scratch.path().to_path_buf(), scratch.token().to_string());
    scratch.remove().expect("remove");
    remove_scratch_dir(&path, &token).expect("second removal is a no-op");
}

#[test]
fn an_invalid_prefix_is_refused() {
    let _serial = serial();
    for prefix in ["", "..", "a/b", "a\\b", "-leading", "has space"] {
        let error = ScratchDir::new(prefix).expect_err(prefix);
        assert_eq!(refusal_of(&error), Some(Refusal::InvalidPrefix), "{prefix}");
    }
}

#[test]
fn empty_dot_and_relative_paths_are_refused_while_the_cwd_is_a_victim() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-cwd").expect("victim");
    let planted = plant(victim.path());
    std::fs::create_dir_all(victim.path().join("child")).expect("child");
    let child_planted = plant(&victim.path().join("child"));
    let token = victim.token().to_string();
    {
        let _cwd = WorkingDirectory::enter(victim.path());
        assert_eq!(
            refused(remove_scratch_dir(Path::new(""), &token)),
            Refusal::EmptyPath
        );
        for relative in [".", "./", "child", "./child"] {
            assert_eq!(
                refused(remove_scratch_dir(Path::new(relative), &token)),
                Refusal::RelativePath,
                "{relative}"
            );
        }
    }
    assert!(planted.exists());
    assert!(child_planted.exists());
}

#[test]
fn a_scratch_dir_that_contains_the_cwd_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-holds-cwd").expect("victim");
    let planted = plant(victim.path());
    let inner = victim.path().join("inner");
    std::fs::create_dir_all(&inner).expect("inner");
    {
        let _cwd = WorkingDirectory::enter(&inner);
        assert_eq!(
            refused(remove_scratch_dir(victim.path(), victim.token())),
            Refusal::ContainsWorkingDirectory
        );
        {
            let _same = WorkingDirectory::enter(victim.path());
            assert_eq!(
                refused(remove_scratch_dir(victim.path(), victim.token())),
                Refusal::ContainsWorkingDirectory
            );
        }
    }
    assert!(planted.exists());
}

#[test]
fn a_parent_directory_component_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-dotdot").expect("victim");
    let planted = plant(victim.path());
    let sneaky = PathBuf::from(format!(
        "{}{sep}x{sep}..",
        victim.path().display(),
        sep = std::path::MAIN_SEPARATOR
    ));
    std::fs::create_dir_all(victim.path().join("x")).expect("x");
    assert_eq!(
        refused(remove_scratch_dir(&sneaky, victim.token())),
        Refusal::ParentComponent
    );
    assert!(planted.exists());
}

#[test]
fn the_temp_dir_itself_is_refused() {
    let _serial = serial();
    let token = "t".repeat(64);
    assert_eq!(
        refused(remove_scratch_dir(&std::env::temp_dir(), &token)),
        Refusal::ScratchRootItself
    );
    assert_eq!(
        refused(remove_scratch_dir(&canonical_temp(), &token)),
        Refusal::ScratchRootItself
    );
}

#[test]
fn a_nested_directory_is_not_a_direct_child_of_the_temp_dir() {
    let _serial = serial();
    let outer = ScratchDir::new("victim-outer").expect("outer");
    let nested = outer.path().join("nested");
    std::fs::create_dir_all(&nested).expect("nested");
    std::fs::write(nested.join(SCRATCH_MARKER_FILE), outer.token()).expect("forged marker");
    let planted = plant(&nested);
    assert_eq!(
        refused(remove_scratch_dir(&nested, outer.token())),
        Refusal::NotDirectChildOfScratchRoot
    );
    assert!(planted.exists());
}

#[test]
fn a_directory_outside_the_temp_dir_is_refused() {
    let _serial = serial();
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    assert_eq!(
        refused(remove_scratch_dir(&manifest, &"t".repeat(64))),
        Refusal::NotDirectChildOfScratchRoot
    );
    assert!(manifest.join("lib.rs").exists());
}

#[test]
fn a_link_to_a_scratch_dir_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-linked").expect("victim");
    let planted = plant(victim.path());
    let link = canonical_temp().join(format!("victim-link-{}", victim.token()));
    if !link_dir(&link, victim.path()) {
        return;
    }
    let outcome = remove_scratch_dir(&link, victim.token());
    unlink_dir(&link);
    assert_eq!(refused(outcome), Refusal::SymbolicLink);
    assert!(planted.exists());
}

#[test]
fn a_missing_marker_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-unmarked").expect("victim");
    let planted = plant(victim.path());
    std::fs::remove_file(victim.path().join(SCRATCH_MARKER_FILE)).expect("drop marker");
    assert_eq!(
        refused(remove_scratch_dir(victim.path(), victim.token())),
        Refusal::MarkerMissing
    );
    assert!(planted.exists());
    std::fs::write(victim.path().join(SCRATCH_MARKER_FILE), victim.token()).expect("restore");
}

#[test]
fn a_mismatched_marker_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-mismatch").expect("victim");
    let planted = plant(victim.path());
    assert_eq!(
        refused(remove_scratch_dir(victim.path(), &"f".repeat(64))),
        Refusal::MarkerMismatch
    );
    assert!(planted.exists());
}

#[test]
fn a_short_token_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("victim-short").expect("victim");
    assert_eq!(
        refused(remove_scratch_dir(victim.path(), "short")),
        Refusal::MissingToken
    );
    assert!(victim.path().exists());
}

#[test]
fn a_scratch_dir_can_live_under_another_absolute_base() {
    let _serial = serial();
    let base = ScratchDir::new("base").expect("base");
    let scratch = ScratchDir::new_in(base.path(), "inner").expect("inner scratch");
    assert_eq!(scratch.path().parent(), Some(base.path()));
    let path = scratch.path().to_path_buf();
    drop(scratch);
    assert!(!path.exists());
    assert!(base.path().exists());
}

#[test]
fn a_scratch_dir_under_a_base_is_not_removable_against_the_temp_root() {
    let _serial = serial();
    let base = ScratchDir::new("base-mismatch").expect("base");
    let scratch = ScratchDir::new_in(base.path(), "inner").expect("inner scratch");
    assert_eq!(
        refused(remove_scratch_dir(scratch.path(), scratch.token())),
        Refusal::NotDirectChildOfScratchRoot
    );
    assert!(scratch.path().exists());
}

#[test]
fn a_relative_or_root_base_is_refused() {
    let _serial = serial();
    for base in ["", ".", "relative"] {
        let error = ScratchDir::new_in(Path::new(base), "base").expect_err(base);
        assert!(refusal_of(&error).is_some(), "{base}: {error}");
    }
    let root = canonical_temp()
        .ancestors()
        .last()
        .expect("root")
        .to_path_buf();
    let error = ScratchDir::new_in(&root, "base").expect_err("root base");
    assert_eq!(refusal_of(&error), Some(Refusal::FilesystemRoot));
}
