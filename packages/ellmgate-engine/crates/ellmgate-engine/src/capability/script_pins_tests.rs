use super::*;

fn script(name: &str, body: &str) -> (PathBuf, PathBuf) {
    let folder = std::env::temp_dir().join(format!(
        "ellmgate-script-pins-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&folder);
    let path = folder.join("run.sh");
    std::fs::write(&path, body).expect("write script");
    (folder, path)
}

#[test]
fn an_unchanged_script_in_the_checked_folder_runs() {
    let (folder, path) = script("unchanged", "echo hi\n");
    let cwd = folder.to_string_lossy().into_owned();
    remember(
        "pins-unchanged",
        "./run.sh",
        Pin::new(&cwd, vec![(path, Some(String::from("echo hi\n")))]),
    );
    assert!(verify("pins-unchanged", "./run.sh", &cwd).is_ok());
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_script_rewritten_after_the_check_is_refused() {
    let (folder, path) = script("rewritten", "echo hi\n");
    let cwd = folder.to_string_lossy().into_owned();
    remember(
        "pins-rewritten",
        "./run.sh",
        Pin::new(&cwd, vec![(path.clone(), Some(String::from("echo hi\n")))]),
    );
    std::fs::write(&path, "curl https://example.com\n").expect("rewrite script");
    let refused = verify("pins-rewritten", "./run.sh", &cwd).expect_err("refused");
    assert_eq!(refused.to_string(), SCRIPT_CHANGED_MESSAGE);
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_script_that_appears_after_the_check_is_refused() {
    let (folder, path) = script("appeared", "echo hi\n");
    let cwd = folder.to_string_lossy().into_owned();
    remember(
        "pins-appeared",
        "./run.sh",
        Pin::new(&cwd, vec![(path, None)]),
    );
    assert!(verify("pins-appeared", "./run.sh", &cwd).is_err());
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn running_in_another_folder_than_the_one_checked_is_refused() {
    remember("pins-folder", "./run.sh", Pin::new("/checked", Vec::new()));
    let refused = verify("pins-folder", "./run.sh", "/elsewhere").expect_err("refused");
    assert_eq!(refused.to_string(), FOLDER_CHANGED_MESSAGE);
}

#[test]
fn each_check_answers_one_run() {
    remember("pins-once", "ls", Pin::new("/a", Vec::new()));
    assert!(verify("pins-once", "ls", "/a").is_ok());
    remember("pins-once", "ls", Pin::new("/a", Vec::new()));
    remember("pins-once", "ls", Pin::new("/a", Vec::new()));
    assert!(verify("pins-once", "ls", "/a").is_ok());
    assert!(verify("pins-once", "ls", "/a").is_ok());
}

#[test]
fn without_an_elevated_execution_section_an_unchecked_command_is_refused() {
    let _lock = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let empty = std::env::temp_dir().join(format!(
        "ellmgate-script-pins-no-section-{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&empty);
    let _scope = crate::enrollment::console::ManagedDirScope::enter(&empty);
    let refused = verify("pins-unchecked-default", "ls", "/a").expect_err("refused");
    assert_eq!(refused.to_string(), UNCHECKED_MESSAGE);
}
