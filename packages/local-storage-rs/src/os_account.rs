use anyhow::Result;

#[cfg(unix)]
pub fn account_name() -> Result<String> {
    crate::account_home::account_name()
}

#[cfg(target_os = "windows")]
pub fn account_name() -> Result<String> {
    crate::windows_acl::with_current_user(windows::lookup_account_name)
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn account_name() -> Result<String> {
    anyhow::bail!("no operating-system account name is defined for this operating system")
}

#[cfg(target_os = "windows")]
mod windows {
    use std::ptr::null_mut;

    use anyhow::{Result, bail};
    use windows_sys::Win32::Security::{LookupAccountSidW, PSID};

    const MAX_ACCOUNT_NAME_UNITS: u32 = 256;

    pub(super) fn lookup_account_name(sid: PSID) -> Result<String> {
        let mut name_units = 0u32;
        let mut domain_units = 0u32;
        let mut kind = 0;
        unsafe {
            LookupAccountSidW(
                std::ptr::null(),
                sid,
                null_mut(),
                &mut name_units,
                null_mut(),
                &mut domain_units,
                &mut kind,
            );
        }
        if name_units == 0 || name_units > MAX_ACCOUNT_NAME_UNITS + 1 {
            bail!("the Windows account name could not be located");
        }
        let mut name = vec![0u16; name_units as usize];
        let mut domain = vec![0u16; domain_units.max(1) as usize];
        if unsafe {
            LookupAccountSidW(
                std::ptr::null(),
                sid,
                name.as_mut_ptr(),
                &mut name_units,
                domain.as_mut_ptr(),
                &mut domain_units,
                &mut kind,
            )
        } == 0
        {
            bail!("the Windows account name could not be located");
        }
        let length = (name_units as usize).min(name.len());
        let text = String::from_utf16(&name[..length])
            .map_err(|_| anyhow::anyhow!("the Windows account name is not valid text"))?;
        if !super::valid_account_name(&text) {
            bail!("the Windows account name is not usable");
        }
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn valid_account_name(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= 256 && !name.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_account_name_ignores_the_user_name_variables() {
        let _guard = crate::test_env_lock::lock();
        let names = ["USER", "USERNAME"];
        let previous: Vec<_> = names.iter().map(std::env::var_os).collect();
        for name in names {
            unsafe { std::env::set_var(name, "decoy-account") };
        }
        let resolved = account_name();
        for (name, value) in names.iter().zip(previous) {
            match value {
                Some(value) => unsafe { std::env::set_var(name, value) },
                None => unsafe { std::env::remove_var(name) },
            }
        }
        let resolved = resolved.expect("account name");
        assert_ne!(resolved, "decoy-account");
        assert!(!resolved.is_empty());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn the_windows_account_name_matches_the_signed_in_user() {
        let _guard = crate::test_env_lock::lock();
        let Some(expected) = std::env::var_os("USERNAME") else {
            return;
        };
        let expected = expected.to_string_lossy().into_owned();
        let resolved = account_name().expect("account name");
        assert!(
            resolved.eq_ignore_ascii_case(&expected),
            "{resolved} != {expected}"
        );
    }
}
