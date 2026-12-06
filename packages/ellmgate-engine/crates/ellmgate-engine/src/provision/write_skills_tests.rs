use std::path::{Path, PathBuf};

use ellmgate_safe_remove::ScratchDir;
use serde_json::json;

use super::write_skill_files;

fn skill(name: &str) -> serde_json::Value {
    json!({ "name": name, "description": "managed", "content": "body" })
}

#[test]
fn an_empty_or_relative_managed_dir_is_refused_before_anything_is_written_or_pruned() {
    let relative = PathBuf::from(format!(
        "ellmgate-relative-managed-{}",
        crate::id_mint::uuid_v4()
    ));
    for dir in [Path::new(""), Path::new("."), relative.as_path()] {
        let error = write_skill_files(&[skill("keep")], dir).expect_err("refused");
        assert!(error.contains("absolute"), "{error}");
    }
    assert!(!relative.exists());
    assert!(!Path::new("skills").join("keep").exists());
}

#[test]
fn unmanaged_skill_dirs_are_pruned_and_managed_ones_kept() {
    let managed = ScratchDir::new("provision-skills-prune").expect("managed");
    let stale = managed.path().join("skills").join("stale");
    std::fs::create_dir_all(stale.join("nested")).expect("stale");
    let skills_dir = write_skill_files(&[skill("keep")], managed.path()).expect("written");
    assert!(skills_dir.join("keep").join("SKILL.md").exists());
    assert!(!stale.exists());
}

#[cfg(windows)]
fn link_dir(link: &Path, target: &Path) -> bool {
    std::process::Command::new("cmd")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(unix)]
fn link_dir(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[test]
fn a_linked_skill_dir_is_never_followed_when_pruning() {
    let victim = ScratchDir::new("provision-skills-victim").expect("victim");
    let planted = victim.path().join("victim.txt");
    std::fs::write(&planted, b"must survive").expect("plant");
    let managed = ScratchDir::new("provision-skills-link").expect("managed");
    let skills = managed.path().join("skills");
    std::fs::create_dir_all(&skills).expect("skills");
    let link = skills.join("escape");
    if !link_dir(&link, victim.path()) {
        return;
    }
    write_skill_files(&[], managed.path()).expect("written");
    let link_left = std::fs::symlink_metadata(&link).is_ok();
    let _ = std::fs::remove_dir(&link).or_else(|_| std::fs::remove_file(&link));
    assert!(!link_left, "the planted link must be removed");
    assert!(planted.exists());
}

#[test]
fn escaping_or_reserved_skill_names_are_rejected_before_anything_is_written() {
    let victim = ScratchDir::new("provision-skills-name-victim").expect("victim");
    let managed = ScratchDir::new("provision-skills-name").expect("managed");
    let escape = format!("ellmgate-escape-{}", crate::id_mint::uuid_v4());
    let victim_name = victim.path().to_string_lossy().into_owned();
    for name in [
        "..".to_string(),
        format!("../../{escape}"),
        format!("..\\..\\{escape}"),
        victim_name,
        "C:".to_string(),
        "\\\\?\\C:\\escape".to_string(),
        "a\0b".to_string(),
        "CON".to_string(),
        "nul".to_string(),
        "AUX".to_string(),
    ] {
        let error = write_skill_files(&[skill("keep"), skill(&name)], managed.path())
            .expect_err("rejected");
        assert!(error.contains("skill name"), "{name:?}: {error}");
    }
    assert!(!managed.path().join("skills").join("keep").exists());
    assert!(!victim.path().join("SKILL.md").exists());
    let parent = managed.path().parent().expect("parent");
    assert!(!parent.join(&escape).exists());
}

#[test]
fn a_skill_renamed_only_by_case_is_kept_when_pruning() {
    let managed = ScratchDir::new("provision-skills-case").expect("managed");
    write_skill_files(&[skill("code-review")], managed.path()).expect("first");
    let skills_dir = write_skill_files(&[skill("Code-Review")], managed.path()).expect("renamed");
    let entries: Vec<String> = std::fs::read_dir(&skills_dir)
        .expect("skills dir")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_lowercase())
        .collect();
    assert_eq!(entries, vec![String::from("code-review")]);
    assert!(skills_dir.join("Code-Review").join("SKILL.md").exists());
}

#[test]
fn the_signed_skills_config_lists_a_digest_of_every_written_skill_file() {
    let managed = ScratchDir::new("provision-skills-digests").expect("managed");
    let skills = [skill("review"), skill("deploy")];
    let skills_dir = write_skill_files(&skills, managed.path()).expect("written");
    let config = super::skills_config(&skills, &skills_dir).expect("config");
    let manifest = crate::skill_integrity::Manifest::from_skills_config(Some(&config));
    for name in ["review", "deploy"] {
        let file = skills_dir.join(name).join("SKILL.md");
        assert!(
            crate::skill_integrity::skill_is_trusted(&file, &manifest, true),
            "{name}"
        );
    }
    std::fs::write(skills_dir.join("review").join("SKILL.md"), "changed").expect("tamper");
    assert!(!crate::skill_integrity::skill_is_trusted(
        &skills_dir.join("review").join("SKILL.md"),
        &manifest,
        true
    ));
}
