use crate::sid_bytes::sid_length;
use anyhow::{bail, Context, Result};
use std::marker::PhantomData;
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{LocalFree, BOOL, HLOCAL};
use windows::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
    ConvertStringSecurityDescriptorToSecurityDescriptorW, ConvertStringSidToSidW,
    GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW, ACCESS_MODE, EXPLICIT_ACCESS_W,
    NO_MULTIPLE_TRUSTEE, SDDL_REVISION_1, SE_FILE_OBJECT, TRUSTEE_IS_SID, TRUSTEE_TYPE, TRUSTEE_W,
};
use windows::Win32::Security::{
    GetSecurityDescriptorControl, GetSecurityDescriptorDacl, GetSecurityDescriptorLength,
    ACE_FLAGS, ACL, DACL_SECURITY_INFORMATION, OBJECT_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PROTECTED,
    UNPROTECTED_DACL_SECURITY_INFORMATION,
};

pub struct LocalAllocation {
    raw: *mut core::ffi::c_void,
}

impl LocalAllocation {
    pub unsafe fn adopt(raw: *mut core::ffi::c_void) -> Self {
        Self { raw }
    }

    pub fn as_ptr(&self) -> *mut core::ffi::c_void {
        self.raw
    }
}

impl Drop for LocalAllocation {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            let _ = unsafe { LocalFree(HLOCAL(self.raw)) };
        }
    }
}

pub fn fill_random(buffer: &mut [u8]) -> Result<()> {
    let length = u32::try_from(buffer.len()).context("random buffer is too large")?;
    let filled = unsafe {
        windows::Win32::Security::Authentication::Identity::RtlGenRandom(
            buffer.as_mut_ptr().cast(),
            length,
        )
    };
    if !filled.as_bool() {
        bail!("RtlGenRandom failed");
    }
    Ok(())
}

pub struct LocalSecurityDescriptor {
    memory: LocalAllocation,
}

impl LocalSecurityDescriptor {
    pub fn from_sddl(sddl: &str) -> Result<Self> {
        let mut raw = PSECURITY_DESCRIPTOR::default();
        let memory = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                &HSTRING::from(sddl),
                SDDL_REVISION_1,
                &mut raw,
                None,
            )
            .context("ConvertStringSecurityDescriptorToSecurityDescriptorW failed")?;
            LocalAllocation::adopt(raw.0)
        };
        if memory.as_ptr().is_null() {
            bail!("ConvertStringSecurityDescriptorToSecurityDescriptorW returned NULL");
        }
        Ok(Self { memory })
    }

    pub fn raw(&self) -> PSECURITY_DESCRIPTOR {
        PSECURITY_DESCRIPTOR(self.memory.as_ptr())
    }

    pub fn length(&self) -> u32 {
        unsafe { GetSecurityDescriptorLength(self.raw()) }
    }

    pub fn dacl(&self) -> Result<*const ACL> {
        let mut present = BOOL::default();
        let mut defaulted = BOOL::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        unsafe { GetSecurityDescriptorDacl(self.raw(), &mut present, &mut dacl, &mut defaulted) }
            .context("GetSecurityDescriptorDacl failed")?;
        if !present.as_bool() || dacl.is_null() {
            bail!("security descriptor has no DACL");
        }
        Ok(dacl)
    }
}

pub struct LocalSid {
    memory: LocalAllocation,
}

impl LocalSid {
    pub fn from_string(sid: &str) -> Result<Self> {
        let mut raw = PSID::default();
        let memory = unsafe {
            ConvertStringSidToSidW(&HSTRING::from(sid), &mut raw)
                .context("ConvertStringSidToSidW failed")?;
            LocalAllocation::adopt(raw.0)
        };
        Ok(Self { memory })
    }

    pub fn raw(&self) -> PSID {
        PSID(self.memory.as_ptr())
    }
}

pub struct LocalAcl {
    raw: *mut ACL,
}

impl LocalAcl {
    pub fn from_raw(raw: *mut ACL) -> Result<Self> {
        if raw.is_null() {
            bail!("SetEntriesInAclW returned a NULL ACL");
        }
        Ok(Self { raw })
    }

    pub fn raw(&self) -> *const ACL {
        self.raw
    }
}

impl Drop for LocalAcl {
    fn drop(&mut self) {
        let _ = unsafe { LocalFree(HLOCAL(self.raw.cast())) };
    }
}

pub struct SidGrant<'a> {
    pub sid: &'a [u8],
    pub access: u32,
    pub mode: ACCESS_MODE,
    pub inheritance: ACE_FLAGS,
    pub trustee_type: TRUSTEE_TYPE,
}

fn explicit_access(grant: &SidGrant<'_>) -> Result<EXPLICIT_ACCESS_W> {
    if sid_length(grant.sid).is_none() {
        bail!("an ACL entry names a malformed SID");
    }
    Ok(EXPLICIT_ACCESS_W {
        grfAccessPermissions: grant.access,
        grfAccessMode: grant.mode,
        grfInheritance: grant.inheritance,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: std::ptr::null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: grant.trustee_type,
            ptstrName: PWSTR(grant.sid.as_ptr().cast_mut().cast()),
        },
    })
}

pub fn merged_acl(grants: &[SidGrant<'_>], base: Option<DaclRef<'_>>) -> Result<LocalAcl> {
    let entries: Vec<EXPLICIT_ACCESS_W> =
        grants.iter().map(explicit_access).collect::<Result<_>>()?;
    let mut merged: *mut ACL = std::ptr::null_mut();
    unsafe { SetEntriesInAclW(Some(&entries), base.map(|dacl| dacl.raw), &mut merged) }
        .ok()
        .context("SetEntriesInAclW failed")?;
    LocalAcl::from_raw(merged)
}

#[derive(Clone, Copy)]
pub struct DaclRef<'a> {
    raw: *const ACL,
    owner: PhantomData<&'a ()>,
}

impl<'a> DaclRef<'a> {
    pub fn bytes(&self) -> &'a [u8] {
        unsafe {
            let header = std::ptr::read_unaligned(self.raw);
            std::slice::from_raw_parts(self.raw.cast::<u8>(), usize::from(header.AclSize))
        }
    }
}

pub struct FileSecurity {
    descriptor: LocalAllocation,
    dacl: *const ACL,
}

impl FileSecurity {
    pub fn read(path: &[u16]) -> Result<Self> {
        if path.last() != Some(&0) {
            bail!("file path is not NUL-terminated");
        }
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut raw = PSECURITY_DESCRIPTOR::default();
        let descriptor = unsafe {
            GetNamedSecurityInfoW(
                PCWSTR(path.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(&mut dacl),
                None,
                &mut raw,
            )
            .ok()
            .context("GetNamedSecurityInfoW (DACL) failed")?;
            LocalAllocation::adopt(raw.0)
        };
        if descriptor.as_ptr().is_null() {
            bail!("GetNamedSecurityInfoW returned no security descriptor");
        }
        Ok(Self { descriptor, dacl })
    }

    pub fn dacl(&self) -> Option<DaclRef<'_>> {
        (!self.dacl.is_null()).then_some(DaclRef {
            raw: self.dacl,
            owner: PhantomData,
        })
    }

    pub fn protection_flag(&self) -> Result<OBJECT_SECURITY_INFORMATION> {
        let mut control: u16 = 0;
        let mut revision: u32 = 0;
        unsafe {
            GetSecurityDescriptorControl(
                PSECURITY_DESCRIPTOR(self.descriptor.as_ptr()),
                &mut control,
                &mut revision,
            )
        }
        .context("GetSecurityDescriptorControl failed")?;
        Ok(if control & SE_DACL_PROTECTED.0 != 0 {
            PROTECTED_DACL_SECURITY_INFORMATION
        } else {
            UNPROTECTED_DACL_SECURITY_INFORMATION
        })
    }
}

pub fn write_file_dacl(
    path: &[u16],
    acl: &LocalAcl,
    flags: OBJECT_SECURITY_INFORMATION,
) -> Result<()> {
    if path.last() != Some(&0) {
        bail!("file path is not NUL-terminated");
    }
    unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(path.as_ptr()),
            SE_FILE_OBJECT,
            flags,
            PSID::default(),
            PSID::default(),
            Some(acl.raw()),
            None,
        )
    }
    .ok()
    .context("SetNamedSecurityInfoW (DACL) failed")
}

pub fn sid_to_string(sid: &[u8]) -> Result<String> {
    if sid_length(sid).is_none() {
        bail!("cannot name a malformed SID");
    }
    let mut text = PWSTR::null();
    let (_memory, converted) = unsafe {
        ConvertSidToStringSidW(PSID(sid.as_ptr().cast_mut().cast()), &mut text)
            .context("ConvertSidToStringSidW failed")?;
        (
            LocalAllocation::adopt(text.0.cast()),
            (!text.is_null()).then(|| text.to_string()),
        )
    };
    converted
        .context("ConvertSidToStringSidW returned NULL")?
        .context("SID string is not UTF-16")
}

pub fn dacl_sddl(descriptor: PSECURITY_DESCRIPTOR) -> Result<String> {
    if descriptor.0.is_null() {
        bail!("security descriptor is NULL");
    }
    let mut text = PWSTR::null();
    let (_memory, converted) = unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor,
            SDDL_REVISION_1,
            DACL_SECURITY_INFORMATION,
            &mut text,
            None,
        )
        .context("ConvertSecurityDescriptorToStringSecurityDescriptorW failed")?;
        (
            LocalAllocation::adopt(text.0.cast()),
            (!text.is_null()).then(|| text.to_string()),
        )
    };
    converted
        .context("ConvertSecurityDescriptorToStringSecurityDescriptorW returned NULL")?
        .context("security descriptor string was not valid UTF-16")
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Security::Authorization::GRANT_ACCESS;
    use windows::Win32::Security::Authorization::TRUSTEE_IS_UNKNOWN;
    use windows::Win32::Security::NO_INHERITANCE;

    const WORLD: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];

    #[test]
    fn a_sid_is_named_in_its_string_form_and_malformed_bytes_are_refused() {
        assert_eq!(sid_to_string(&WORLD).unwrap(), "S-1-1-0");
        assert!(sid_to_string(&WORLD[..11]).is_err());
        assert!(sid_to_string(&[]).is_err());
    }

    #[test]
    fn an_acl_is_built_only_from_well_formed_sids() {
        let grant = |sid| SidGrant {
            sid,
            access: 1,
            mode: GRANT_ACCESS,
            inheritance: NO_INHERITANCE,
            trustee_type: TRUSTEE_IS_UNKNOWN,
        };
        let acl = merged_acl(&[grant(&WORLD)], None).unwrap();
        assert!(!acl.raw().is_null());
        assert!(merged_acl(&[grant(&WORLD[..10])], None).is_err());
    }

    #[test]
    fn a_descriptor_reports_its_length_and_dacl() {
        let descriptor = LocalSecurityDescriptor::from_sddl("D:(A;;GA;;;WD)").unwrap();
        assert!(descriptor.length() > 0);
        assert!(!descriptor.dacl().unwrap().is_null());
        assert_eq!(dacl_sddl(descriptor.raw()).unwrap(), "D:(A;;GA;;;WD)");
    }

    #[test]
    fn a_file_dacl_is_read_as_bytes_the_ace_parser_accepts() {
        let path: Vec<u16> = std::env::temp_dir()
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let security = FileSecurity::read(&path).unwrap();
        let dacl = security.dacl().unwrap();
        assert!(!crate::acl_entries::aces(dacl.bytes()).unwrap().is_empty());
        assert!(security.protection_flag().is_ok());
        assert!(FileSecurity::read(&path[..path.len() - 1]).is_err());
    }
}
