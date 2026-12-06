use anyhow::{bail, Result};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::Security::{DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyExW, RegDeleteTreeW, RegOpenKeyExW, RegQueryValueExW,
    RegSetKeySecurity, RegSetValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_ALL_ACCESS, KEY_READ,
    KEY_WOW64_64KEY, REG_DWORD, REG_OPTION_NON_VOLATILE, REG_VALUE_TYPE,
};

use crate::firewall_marker::{FirewallMarker, MARKER_KEY_PATH, MARKER_KEY_SDDL};
use crate::win_security::LocalSecurityDescriptor;

const PARENT_KEY_PATH: &str = "SOFTWARE\\Ellmgate";

struct OwnedKey(HKEY);

impl Drop for OwnedKey {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn win32(rc: WIN32_ERROR, call: &str) -> Result<()> {
    if rc != ERROR_SUCCESS {
        bail!("{call} failed: {:#x}", rc.0);
    }
    Ok(())
}

fn open_for_read() -> Result<Option<OwnedKey>> {
    let mut key = HKEY::default();
    let rc = unsafe {
        RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(MARKER_KEY_PATH),
            0,
            KEY_READ | KEY_WOW64_64KEY,
            &mut key,
        )
    };
    if rc == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    win32(rc, "RegOpenKeyExW")?;
    Ok(Some(OwnedKey(key)))
}

fn read_dword(key: &OwnedKey, name: &str) -> Option<u32> {
    let mut kind = REG_VALUE_TYPE::default();
    let mut data = [0u8; 4];
    let mut size = u32::try_from(data.len()).ok()?;
    let rc = unsafe {
        RegQueryValueExW(
            key.0,
            &HSTRING::from(name),
            None,
            Some(&mut kind),
            Some(data.as_mut_ptr()),
            Some(&mut size),
        )
    };
    if rc != ERROR_SUCCESS || kind != REG_DWORD || size != 4 {
        return None;
    }
    Some(u32::from_le_bytes(data))
}

pub fn read_marker() -> Result<Option<FirewallMarker>> {
    let Some(key) = open_for_read()? else {
        return Ok(None);
    };
    Ok(FirewallMarker::from_values(|name| read_dword(&key, name)))
}

fn protect_key(key: &OwnedKey) -> Result<()> {
    let descriptor = LocalSecurityDescriptor::from_sddl(MARKER_KEY_SDDL)?;
    let rc = unsafe {
        RegSetKeySecurity(
            key.0,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            descriptor.raw(),
        )
    };
    win32(rc, "RegSetKeySecurity")
}

pub fn write_marker(marker: FirewallMarker) -> Result<()> {
    let mut key = HKEY::default();
    let rc = unsafe {
        RegCreateKeyExW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(MARKER_KEY_PATH),
            0,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_ALL_ACCESS | KEY_WOW64_64KEY,
            None,
            &mut key,
            None,
        )
    };
    win32(rc, "RegCreateKeyExW")?;
    let key = OwnedKey(key);
    protect_key(&key)?;
    marker
        .to_values()
        .into_iter()
        .try_for_each(|(name, value)| {
            let bytes = value.to_le_bytes();
            let rc =
                unsafe { RegSetValueExW(key.0, &HSTRING::from(name), 0, REG_DWORD, Some(&bytes)) };
            win32(rc, "RegSetValueExW")
        })
}

pub fn delete_marker() -> Result<()> {
    let rc = unsafe { RegDeleteTreeW(HKEY_LOCAL_MACHINE, &HSTRING::from(MARKER_KEY_PATH)) };
    if rc != ERROR_SUCCESS && rc != ERROR_FILE_NOT_FOUND {
        win32(rc, "RegDeleteTreeW")?;
    }
    let sandbox = unsafe {
        RegDeleteKeyExW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(MARKER_KEY_PATH),
            KEY_WOW64_64KEY.0,
            0,
        )
    };
    if sandbox != ERROR_SUCCESS && sandbox != ERROR_FILE_NOT_FOUND {
        win32(sandbox, "RegDeleteKeyExW")?;
    }
    unsafe {
        let _ = RegDeleteKeyExW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(PARENT_KEY_PATH),
            KEY_WOW64_64KEY.0,
            0,
        );
    }
    Ok(())
}
