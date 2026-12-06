use std::path::{Path, PathBuf};

use super::*;
use crate::refusal::{Refusal, refusal_of};
use crate::scratch::ScratchDir;
use crate::test_support::{EnvVars, WorkingDirectory, link_dir, plant, serial, unlink_dir};

fn reason(path: &Path) -> Refusal {
    check_removal_target(path)
        .expect_err("target must be refused")
        .reason()
}

#[test]
fn empty_dot_and_relative_targets_are_refused_while_the_cwd_is_a_victim() {
    let _serial = serial();
    let victim = ScratchDir::new("guard-victim").expect("victim");
    let planted = plant(victim.path());
    std::fs::create_dir_all(victim.path().join("child")).expect("child");
    {
        let _cwd = WorkingDirectory::enter(victim.path());
        assert_eq!(reason(Path::new("")), Refusal::EmptyPath);
        for relative in [".", "./", "child", "./child", ".."] {
            assert_eq!(
                reason(Path::new(relative)),
                Refusal::RelativePath,
                "{relative}"
            );
            let error = remove_dir_all_checked(Path::new(relative)).expect_err(relative);
            assert_eq!(refusal_of(&error), Some(Refusal::RelativePath));
        }
    }
    assert!(planted.exists());
    assert!(victim.path().join("child").exists());
}

#[test]
fn a_target_that_is_or_contains_the_cwd_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("guard-cwd").expect("victim");
    let planted = plant(victim.path());
    let inner = victim.path().join("inner");
    std::fs::create_dir_all(&inner).expect("inner");
    {
        let _cwd = WorkingDirectory::enter(&inner);
        assert_eq!(reason(victim.path()), Refusal::ContainsWorkingDirectory);
        assert_eq!(reason(&inner), Refusal::ContainsWorkingDirectory);
        let error = remove_dir_all_checked(victim.path()).expect_err("refused");
        assert_eq!(refusal_of(&error), Some(Refusal::ContainsWorkingDirectory));
    }
    assert!(planted.exists());
}

#[test]
fn a_target_that_contains_the_manifest_dir_is_refused() {
    let _serial = serial();
    let Some(manifest) = std::env::var_os("CARGO_MANIFEST_DIR").map(PathBuf::from) else {
        return;
    };
    let elsewhere = ScratchDir::new("guard-elsewhere").expect("elsewhere");
    let _cwd = WorkingDirectory::enter(elsewhere.path());
    assert_eq!(reason(&manifest), Refusal::ContainsManifestDirectory);
    let parent = manifest.parent().expect("parent");
    assert_eq!(reason(parent), Refusal::ContainsManifestDirectory);
}

#[test]
fn a_parent_directory_component_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("guard-dotdot").expect("victim");
    std::fs::create_dir_all(victim.path().join("x")).expect("x");
    assert_eq!(
        reason(&PathBuf::from(format!(
            "{}{sep}x{sep}..",
            victim.path().display(),
            sep = std::path::MAIN_SEPARATOR
        ))),
        Refusal::ParentComponent
    );
}

#[test]
fn a_filesystem_root_is_refused() {
    let _serial = serial();
    let temp = std::fs::canonicalize(std::env::temp_dir()).expect("temp");
    let root = temp.ancestors().last().expect("root").to_path_buf();
    let refusal = reason(&root);
    assert!(
        matches!(
            refusal,
            Refusal::FilesystemRoot | Refusal::ContainsWorkingDirectory
        ),
        "{refusal:?}"
    );
}

#[test]
fn the_temp_dir_itself_is_refused() {
    let _serial = serial();
    assert_eq!(reason(&std::env::temp_dir()), Refusal::ScratchRootItself);
}

#[test]
fn the_home_directory_is_refused() {
    let _serial = serial();
    let Some(home) = ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
        .find(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
    else {
        return;
    };
    let elsewhere = ScratchDir::new("guard-home").expect("elsewhere");
    let _cwd = WorkingDirectory::enter(elsewhere.path());
    let refusal = reason(&home);
    assert!(
        matches!(
            refusal,
            Refusal::ContainsHomeDirectory
                | Refusal::ContainsWorkingDirectory
                | Refusal::ContainsManifestDirectory
                | Refusal::FilesystemRoot
        ),
        "{refusal:?}"
    );
}

#[test]
fn a_link_target_is_refused() {
    let _serial = serial();
    let victim = ScratchDir::new("guard-link-target").expect("victim");
    let planted = plant(victim.path());
    let holder = ScratchDir::new("guard-link-holder").expect("holder");
    let link = holder.path().join("escape");
    if !link_dir(&link, victim.path()) {
        return;
    }
    let refusal = check_removal_target(&link).map(|_| ());
    unlink_dir(&link);
    assert_eq!(
        refusal.expect_err("refused").reason(),
        Refusal::SymbolicLink
    );
    assert!(planted.exists());
}

#[test]
fn a_file_target_is_refused() {
    let _serial = serial();
    let holder = ScratchDir::new("guard-file").expect("holder");
    let file = plant(holder.path());
    assert_eq!(reason(&file), Refusal::NotADirectory);
}

#[test]
fn a_safe_absolute_directory_is_removed() {
    let _serial = serial();
    let holder = ScratchDir::new("guard-remove").expect("holder");
    let target = holder.path().join("owned");
    std::fs::create_dir_all(target.join("deep")).expect("deep");
    plant(&target.join("deep"));
    remove_dir_all_checked(&target).expect("removed");
    assert!(!target.exists());
    assert!(holder.path().exists());
}

#[test]
fn a_missing_absolute_target_reports_not_found() {
    let _serial = serial();
    let holder = ScratchDir::new("guard-missing").expect("holder");
    let error = remove_dir_all_checked(&holder.path().join("absent")).expect_err("missing");
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
}

#[test]
fn every_home_variable_is_protected_even_when_home_points_at_a_missing_dir() {
    let _serial = serial();
    let users = ScratchDir::new("guard-users").expect("users");
    let profile = users.path().join("profile-user");
    std::fs::create_dir_all(&profile).expect("profile");
    plant(&profile);
    let missing = users.path().join("missing-home");
    let _env = EnvVars::set(&[("HOME", &missing), ("USERPROFILE", &profile)]);
    assert_eq!(reason(&profile), Refusal::ContainsHomeDirectory);
    assert_eq!(reason(users.path()), Refusal::ContainsHomeDirectory);
    assert!(profile.join("victim.txt").exists());
}

#[test]
fn ancestors_of_a_missing_home_are_protected() {
    let _serial = serial();
    let holder = ScratchDir::new("guard-missing-home").expect("holder");
    let parent = holder.path().join("users");
    std::fs::create_dir_all(&parent).expect("users");
    let missing = parent.join("nobody").join("home");
    let _env = EnvVars::set(&[("HOME", &missing), ("USERPROFILE", &missing)]);
    assert_eq!(reason(&parent), Refusal::ContainsHomeDirectory);
    assert_eq!(reason(holder.path()), Refusal::ContainsHomeDirectory);
}
