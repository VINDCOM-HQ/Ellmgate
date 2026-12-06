use super::*;

#[test]
fn the_machine_folders_are_the_fixed_administrator_locations() {
    assert_eq!(
        macos_machine_dir(),
        PathBuf::from("/Library/Application Support/ellmgate")
    );
    assert_eq!(linux_machine_dir(), PathBuf::from("/etc/ellmgate"));
    assert_eq!(
        windows_machine_dir(Path::new(r"C:\ProgramData")),
        Path::new(r"C:\ProgramData").join("ellmgate")
    );
}

#[test]
fn the_per_user_folders_sit_under_the_account_home_or_local_app_data() {
    assert_eq!(
        macos_user_dir(Path::new("/Users/someone")),
        PathBuf::from("/Users/someone/Library/Application Support/ellmgate")
    );
    assert_eq!(
        linux_user_dir(Path::new("/home/someone")),
        PathBuf::from("/home/someone/.local/share/ellmgate")
    );
    assert_eq!(
        windows_user_dir(Path::new(r"C:\Users\someone\AppData\Local")),
        Path::new(r"C:\Users\someone\AppData\Local").join("Ellmgate")
    );
}

#[test]
fn the_per_user_folder_is_never_inside_the_machine_folder() {
    let user = user_dir().expect("per-user folder");
    let machine = machine_dir().expect("machine folder");
    assert!(user.is_absolute());
    assert!(machine.is_absolute());
    assert!(!user.starts_with(&machine));
}

#[cfg(target_os = "windows")]
#[test]
fn the_windows_folders_come_from_the_system_not_the_environment() {
    let _guard = crate::test_env_lock::lock();
    let names = ["LOCALAPPDATA", "ProgramData", "USERPROFILE"];
    let previous: Vec<_> = names.iter().map(std::env::var_os).collect();
    for name in names {
        unsafe { std::env::set_var(name, r"C:\decoy") };
    }
    let user = user_dir();
    let machine = machine_dir();
    let home = account_home();
    for (name, value) in names.iter().zip(previous) {
        match value {
            Some(value) => unsafe { std::env::set_var(name, value) },
            None => unsafe { std::env::remove_var(name) },
        }
    }
    for path in [user, machine, home] {
        let path = path.expect("known folder");
        assert!(!path.starts_with(r"C:\decoy"), "{}", path.display());
    }
}

#[cfg(unix)]
#[test]
fn the_unix_account_home_comes_from_the_password_database_not_home() {
    let _guard = crate::test_env_lock::lock();
    let previous = std::env::var_os("HOME");
    unsafe { std::env::set_var("HOME", "/nonexistent-ellmgate-home") };
    let home = account_home();
    match previous {
        Some(value) => unsafe { std::env::set_var("HOME", value) },
        None => unsafe { std::env::remove_var("HOME") },
    }
    let home = home.expect("account home");
    assert_ne!(home, PathBuf::from("/nonexistent-ellmgate-home"));
}

#[test]
fn the_data_folder_is_the_single_per_user_root_on_every_platform() {
    let data = user_data_dir().expect("data folder");
    assert!(data.is_absolute());
    assert_eq!(data, user_dir().expect("per-user folder"));
}
