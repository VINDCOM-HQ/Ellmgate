use super::*;

#[test]
fn the_old_state_entries_move_into_the_state_folder_of_the_user_root() {
    let home = PathBuf::from("/accounts/someone");
    let target = UserLayout::at(PathBuf::from("/accounts/someone/root"));
    let planned = moves(&home, &target);
    let old_state = home.join(".local").join("state").join("ellmgate");
    for name in STATE_ENTRIES {
        assert!(
            planned.contains(&(old_state.join(name), target.state.join(name))),
            "{name}"
        );
    }
    assert!(planned.iter().all(|(old, _)| !old.ends_with("logs")));
}

#[test]
fn only_linux_moves_the_managed_folders_out_of_the_config_dotfolder() {
    let home = PathBuf::from("/accounts/someone");
    let target = UserLayout::at(PathBuf::from("/accounts/someone/root"));
    let planned = moves(&home, &target);
    let managed = (
        home.join(".config").join("ellmgate").join("managed"),
        target.managed.clone(),
    );
    assert_eq!(
        planned.contains(&managed),
        cfg!(all(unix, not(target_os = "macos")))
    );
}

#[test]
fn a_moved_queue_is_found_at_the_new_state_folder() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("legacy-state-move").expect("scratch");
    let home = scratch.path().join("home");
    let target = UserLayout::at(scratch.path().join("root"));
    let old = legacy_state_dir(&home).join(crate::audit::queue::QUEUE_FILE);
    std::fs::create_dir_all(old.parent().expect("parent")).expect("old state");
    std::fs::write(&old, b"{}").expect("queue");
    for (from, to) in moves(&home, &target) {
        layout::migrate_legacy_entry(&from, &to).expect("move");
    }
    assert!(target.state.join(crate::audit::queue::QUEUE_FILE).is_file());
    assert!(!old.exists());
}
