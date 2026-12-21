use crate::config::{HARNESS_CHECKS_DIR, harness_checks_in};

pub(super) fn bwrap_args(private_root: &str) -> Vec<String> {
    let checks = harness_checks_in(private_root);
    vec![String::from("--ro-bind-try"), checks.clone(), checks]
}

pub(super) fn firejail_args(private_root: &str) -> Vec<String> {
    vec![format!("--read-only={}", harness_checks_in(private_root))]
}

pub(super) fn seatbelt_lines(private_root: &str) -> Vec<String> {
    let checks = harness_checks_in(private_root);
    vec![
        format!("(allow file-read* (subpath \"{checks}\"))"),
        format!("(deny file-write* (subpath \"{checks}\"))"),
    ]
}

pub(super) fn landlock_read(private_root: &str, is_dir: &dyn Fn(&str) -> bool) -> Vec<String> {
    let checks = harness_checks_in(private_root);
    if is_dir(&checks) {
        vec![checks]
    } else {
        Vec::new()
    }
}

pub(super) fn windows_read_args(private_root: &str) -> Vec<String> {
    let root = private_root.trim_end_matches(['\\', '/']);
    vec![
        String::from("--read-path"),
        format!("{root}\\{HARNESS_CHECKS_DIR}"),
    ]
}

pub(super) fn existing_dir(path: &str) -> bool {
    std::path::Path::new(path).is_dir()
}

#[cfg(test)]
#[path = "harness_checks_tests.rs"]
mod tests;
