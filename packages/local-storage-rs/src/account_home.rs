use std::ffi::{CStr, OsStr};
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;

use anyhow::{Result, bail};

const INITIAL_BUFFER: usize = 4 * 1024;
const MAX_BUFFER: usize = 1024 * 1024;
const MAX_ACCOUNT_NAME_BYTES: usize = 256;

fn with_account_entry<T>(read: impl Fn(&libc::passwd) -> Option<T>) -> Option<T> {
    let uid = unsafe { libc::getuid() };
    let mut size = INITIAL_BUFFER;
    loop {
        let mut buffer = vec![0 as libc::c_char; size];
        let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
        let mut found: *mut libc::passwd = std::ptr::null_mut();
        let status = unsafe {
            libc::getpwuid_r(
                uid,
                &mut entry,
                buffer.as_mut_ptr(),
                buffer.len(),
                &mut found,
            )
        };
        if status == libc::ERANGE && size < MAX_BUFFER {
            size *= 2;
            continue;
        }
        if status != 0 || found.is_null() {
            return None;
        }
        return read(&entry);
    }
}

fn field_bytes(field: *const libc::c_char) -> Option<Vec<u8>> {
    if field.is_null() {
        return None;
    }
    Some(unsafe { CStr::from_ptr(field) }.to_bytes().to_vec())
}

fn absolute_field(field: *const libc::c_char) -> Option<Option<PathBuf>> {
    let path = PathBuf::from(OsStr::from_bytes(&field_bytes(field)?));
    Some(path.is_absolute().then_some(path))
}

pub fn account_home_dir() -> Result<PathBuf> {
    match with_account_entry(|entry| absolute_field(entry.pw_dir)) {
        Some(Some(home)) => Ok(home),
        Some(None) => bail!("the account home directory is not an absolute path"),
        None => bail!("the account home directory could not be located"),
    }
}

pub fn account_shell() -> Result<PathBuf> {
    match with_account_entry(|entry| absolute_field(entry.pw_shell)) {
        Some(Some(shell)) => Ok(shell),
        _ => bail!("the account login shell could not be located"),
    }
}

pub fn account_name() -> Result<String> {
    with_account_entry(|entry| field_bytes(entry.pw_name))
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .filter(|name| valid_account_name(name))
        .ok_or_else(|| anyhow::anyhow!("the operating-system account name could not be located"))
}

pub(crate) fn valid_account_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= MAX_ACCOUNT_NAME_BYTES && !name.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_account_home_comes_from_the_password_database_as_an_absolute_path() {
        let home = account_home_dir().expect("account home");
        assert!(home.is_absolute());
    }

    #[test]
    fn the_account_name_comes_from_the_password_database_not_the_environment() {
        let _guard = crate::test_env_lock::lock();
        let previous = std::env::var_os("USER");
        unsafe { std::env::set_var("USER", "decoy-account") };
        let name = account_name();
        match previous {
            Some(value) => unsafe { std::env::set_var("USER", value) },
            None => unsafe { std::env::remove_var("USER") },
        }
        let name = name.expect("account name");
        assert_ne!(name, "decoy-account");
        assert!(valid_account_name(&name));
    }

    #[test]
    fn the_login_shell_is_an_absolute_path() {
        assert!(account_shell().expect("login shell").is_absolute());
    }

    #[test]
    fn account_names_must_be_short_printable_text() {
        assert!(valid_account_name("alice"));
        assert!(!valid_account_name(""));
        assert!(!valid_account_name("alice\nbob"));
        assert!(!valid_account_name(&"a".repeat(257)));
    }
}
