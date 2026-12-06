use super::*;
use crate::{Binding, SecureStore};

fn real_root() -> PathBuf {
    crate::managed_paths::user_data_dir().expect("the per-user data folder")
}

fn probe_name() -> String {
    let mut random = [0u8; 6];
    getrandom::getrandom(&mut random).expect("random");
    format!("ellmgate-guard-probe-{}", hex::encode(random))
}

#[test]
fn a_path_inside_the_real_data_folder_is_recognised() {
    let inside = real_root().join("config-trust").join("anchor-v2");
    assert!(is_real_user_data(&inside));
    assert!(is_real_user_data(&real_root()));
}

#[test]
fn a_temporary_root_is_not_real_data() {
    assert!(!is_real_user_data(&std::env::temp_dir().join(probe_name())));
}

#[test]
fn a_sibling_folder_that_only_shares_a_name_prefix_is_not_real_data() {
    let root = real_root();
    let sibling = root.parent().expect("parent").join(format!(
        "{}-sibling",
        root.file_name().expect("name").to_string_lossy()
    ));
    assert!(!is_real_user_data(&sibling));
}

#[cfg(target_os = "windows")]
#[test]
fn a_differently_cased_or_verbatim_windows_path_is_still_real_data() {
    let upper = PathBuf::from(real_root().to_string_lossy().to_uppercase()).join("storage");
    assert!(is_real_user_data(&upper));
    let verbatim = PathBuf::from(format!(r"\\?\{}", real_root().display())).join("storage");
    assert!(is_real_user_data(&verbatim));
}

#[test]
fn a_test_that_opens_a_store_in_the_real_data_folder_fails_before_touching_anything() {
    let probe = real_root().join(probe_name());
    let attempt = std::panic::catch_unwind(|| {
        SecureStore::open_with_key(
            probe.clone(),
            Binding::local(String::from("guard")).expect("binding"),
            [9; 32],
        )
    });
    assert!(attempt.is_err());
    assert!(!probe.exists());
}

#[test]
fn a_test_that_records_a_notice_in_the_real_data_folder_fails_before_writing() {
    let attempt =
        std::panic::catch_unwind(|| crate::recovery_notice::take_notices(&real_root(), "guard"));
    assert!(attempt.is_err());
}
