use crate::win_security::LocalSecurityDescriptor;
use anyhow::{bail, Result};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::Security::OBJECT_SECURITY_INFORMATION;
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
    RegSetKeySecurity, RegSetValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_ALL_ACCESS, KEY_WOW64_64KEY,
    REG_OPTION_NON_VOLATILE, REG_SAM_FLAGS, REG_VALUE_TYPE,
};

pub struct MachineKey(HKEY);

impl Drop for MachineKey {
    fn drop(&mut self) {
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

struct QueryOutcome {
    status: WIN32_ERROR,
    kind: REG_VALUE_TYPE,
    size: usize,
}

impl MachineKey {
    pub fn create(path: &str) -> Result<Self> {
        let mut key = HKEY::default();
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                &HSTRING::from(path),
                0,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_ALL_ACCESS | KEY_WOW64_64KEY,
                None,
                &mut key,
                None,
            )
        };
        if rc != ERROR_SUCCESS {
            bail!("RegCreateKeyExW failed: {:#x}", rc.0);
        }
        Ok(Self(key))
    }

    pub fn open(path: &str, access: REG_SAM_FLAGS) -> Option<Self> {
        let mut key = HKEY::default();
        let rc = unsafe {
            RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                &HSTRING::from(path),
                0,
                access | KEY_WOW64_64KEY,
                &mut key,
            )
        };
        (rc == ERROR_SUCCESS).then_some(Self(key))
    }

    pub fn set_value(&self, name: &str, kind: REG_VALUE_TYPE, data: &[u8]) -> WIN32_ERROR {
        unsafe { RegSetValueExW(self.0, &HSTRING::from(name), 0, kind, Some(data)) }
    }

    pub fn delete_value(&self, name: &str) -> WIN32_ERROR {
        unsafe { RegDeleteValueW(self.0, &HSTRING::from(name)) }
    }

    pub fn set_security(
        &self,
        information: OBJECT_SECURITY_INFORMATION,
        descriptor: &LocalSecurityDescriptor,
    ) -> WIN32_ERROR {
        unsafe { RegSetKeySecurity(self.0, information, descriptor.raw()) }
    }

    fn query(&self, name: &HSTRING, data: Option<&mut [u8]>) -> QueryOutcome {
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = data
            .as_ref()
            .map_or(0, |buffer| u32::try_from(buffer.len()).unwrap_or(u32::MAX));
        let status = unsafe {
            RegQueryValueExW(
                self.0,
                name,
                None,
                Some(&mut kind),
                data.map(|buffer| buffer.as_mut_ptr()),
                Some(&mut size),
            )
        };
        QueryOutcome {
            status,
            kind,
            size: size as usize,
        }
    }

    pub fn read_value(
        &self,
        name: &str,
        expected: REG_VALUE_TYPE,
        limit: usize,
    ) -> Option<Vec<u8>> {
        let name = HSTRING::from(name);
        let probe = self.query(&name, None);
        if probe.status != ERROR_SUCCESS || probe.kind != expected || probe.size > limit {
            return None;
        }
        let mut data = vec![0u8; probe.size];
        let read = self.query(&name, Some(&mut data));
        if read.status != ERROR_SUCCESS || read.kind != expected {
            return None;
        }
        data.truncate(read.size);
        Some(data)
    }
}

pub fn delete_machine_tree(path: &str) -> WIN32_ERROR {
    unsafe { RegDeleteTreeW(HKEY_LOCAL_MACHINE, &HSTRING::from(path)) }
}
