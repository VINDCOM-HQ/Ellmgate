use crate::acl_entries::dacl_grants_mask as acl_grants_mask;
use crate::sid_bytes::sid_length;
use crate::win_security::{merged_acl, write_file_dacl, FileSecurity, SidGrant};
use crate::write_scope::capability_name;
use anyhow::{bail, Context, Result};
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::core::HSTRING;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Authorization::{
    ACCESS_MODE, GRANT_ACCESS, REVOKE_ACCESS, TRUSTEE_IS_WELL_KNOWN_GROUP,
};
use windows::Win32::Security::{
    DeriveCapabilitySidsFromName, GetLengthSid, DACL_SECURITY_INFORMATION, NO_INHERITANCE, PSID,
    SUB_CONTAINERS_AND_OBJECTS_INHERIT,
};
use windows::Win32::Storage::FileSystem::{
    DELETE, FILE_DELETE_CHILD, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
};

pub fn write_mask() -> u32 {
    FILE_GENERIC_READ.0
        | FILE_GENERIC_WRITE.0
        | FILE_GENERIC_EXECUTE.0
        | DELETE.0
        | FILE_DELETE_CHILD.0
}

pub struct WriteSid {
    capability: Vec<u8>,
    restricting: Vec<u8>,
}

impl WriteSid {
    pub fn for_path(path: &Path) -> Result<Self> {
        let capability = derive_capability(&capability_name(path))?;
        let restricting = restricting_sid_from(&capability)?;
        Ok(Self {
            capability,
            restricting,
        })
    }

    pub fn capability_psid(&self) -> PSID {
        PSID(self.capability.as_ptr() as *mut _)
    }

    pub fn restricting_psid(&self) -> PSID {
        PSID(self.restricting.as_ptr() as *mut _)
    }

    pub fn both(&self) -> [&[u8]; 2] {
        [&self.capability, &self.restricting]
    }
}

pub fn restricting_sid_from(capability: &[u8]) -> Result<Vec<u8>> {
    let count = usize::from(*capability.get(1).unwrap_or(&0));
    if count < 4 || capability.len() < 8 + count * 4 {
        bail!("derived capability SID is too short");
    }
    let tail = &capability[8 + (count - 4) * 4..8 + count * 4];
    let header = [1u8, 5, 0, 0, 0, 0, 0, 5];
    Ok(header
        .iter()
        .copied()
        .chain(21u32.to_le_bytes())
        .chain(tail.iter().copied())
        .collect())
}

struct LocalSidArray {
    sids: *mut PSID,
    count: u32,
}

impl LocalSidArray {
    fn empty() -> Self {
        Self {
            sids: std::ptr::null_mut(),
            count: 0,
        }
    }

    fn first_copied(&self) -> Option<Vec<u8>> {
        if self.sids.is_null() || self.count == 0 {
            return None;
        }
        let copied = unsafe {
            let sid = *self.sids;
            if sid.0.is_null() {
                return None;
            }
            let length = GetLengthSid(sid) as usize;
            std::slice::from_raw_parts(sid.0.cast::<u8>(), length).to_vec()
        };
        (sid_length(&copied) == Some(copied.len())).then_some(copied)
    }
}

impl Drop for LocalSidArray {
    fn drop(&mut self) {
        if self.sids.is_null() {
            return;
        }
        unsafe {
            for index in 0..self.count as usize {
                let sid = *self.sids.add(index);
                if !sid.0.is_null() {
                    let _ = LocalFree(HLOCAL(sid.0));
                }
            }
            let _ = LocalFree(HLOCAL(self.sids.cast()));
        }
    }
}

fn derive_capability(name: &str) -> Result<Vec<u8>> {
    let mut groups = LocalSidArray::empty();
    let mut capabilities = LocalSidArray::empty();
    unsafe {
        DeriveCapabilitySidsFromName(
            &HSTRING::from(name),
            &mut groups.sids,
            &mut groups.count,
            &mut capabilities.sids,
            &mut capabilities.count,
        )
    }
    .context("DeriveCapabilitySidsFromName failed")?;
    capabilities
        .first_copied()
        .context("DeriveCapabilitySidsFromName returned no SID")
}

fn wide(path: &Path) -> Vec<u16> {
    OsStr::new(path.as_os_str())
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn dacl_grants_mask(
    security: &FileSecurity,
    sid: &[u8],
    needs_inheritance: bool,
    wanted: u32,
) -> Result<bool> {
    match security.dacl() {
        None => Ok(true),
        Some(dacl) => acl_grants_mask(dacl.bytes(), sid, needs_inheritance, wanted),
    }
}

fn grants_all(
    security: &FileSecurity,
    trustees: &[&[u8]],
    needs_inheritance: bool,
) -> Result<bool> {
    for trustee in trustees.iter().copied() {
        if !dacl_grants_mask(security, trustee, needs_inheritance, write_mask())? {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
pub fn has_write_access(path: &Path, sid: &WriteSid) -> Result<bool> {
    let security = FileSecurity::read(&wide(path))?;
    grants_all(&security, &sid.both(), path.is_dir())
}

#[cfg(test)]
pub fn grants_mask(path: &Path, trustee: &[u8], mask: u32) -> Result<bool> {
    let security = FileSecurity::read(&wide(path))?;
    dacl_grants_mask(&security, trustee, path.is_dir(), mask)
}

#[cfg(test)]
pub fn grants_trustee(path: &Path, trustee: &[u8]) -> Result<bool> {
    let security = FileSecurity::read(&wide(path))?;
    dacl_grants_mask(&security, trustee, path.is_dir(), write_mask())
}

pub fn ensure_write_access(path: &Path, sid: &WriteSid) -> Result<()> {
    ensure_access(path, &sid.both())
}

pub fn ensure_trustee_access(path: &Path, trustee: &[u8]) -> Result<()> {
    ensure_access(path, &[trustee])
}

pub fn read_mask() -> u32 {
    FILE_GENERIC_READ.0 | FILE_GENERIC_EXECUTE.0
}

pub fn ensure_read_access(path: &Path, trustee: &[u8]) -> Result<()> {
    let security = FileSecurity::read(&wide(path))?;
    if dacl_grants_mask(&security, trustee, path.is_dir(), read_mask())? {
        return Ok(());
    }
    change_dacl(path, &[trustee], GRANT_ACCESS, read_mask())
}

pub fn remove_access(path: &Path, trustees: &[&[u8]]) -> Result<()> {
    change_dacl(path, trustees, REVOKE_ACCESS, write_mask())
}

fn ensure_access(path: &Path, trustees: &[&[u8]]) -> Result<()> {
    let security = FileSecurity::read(&wide(path))?;
    if grants_all(&security, trustees, path.is_dir())? {
        return Ok(());
    }
    change_dacl(path, trustees, GRANT_ACCESS, write_mask())
}

fn change_dacl(path: &Path, trustees: &[&[u8]], mode: ACCESS_MODE, mask: u32) -> Result<()> {
    let target = wide(path);
    let inheritance = if path.is_dir() {
        SUB_CONTAINERS_AND_OBJECTS_INHERIT
    } else {
        NO_INHERITANCE
    };
    let security = FileSecurity::read(&target)?;
    let grants: Vec<SidGrant<'_>> = trustees
        .iter()
        .map(|sid| SidGrant {
            sid,
            access: mask,
            mode,
            inheritance,
            trustee_type: TRUSTEE_IS_WELL_KNOWN_GROUP,
        })
        .collect();
    let merged = merged_acl(&grants, security.dacl())?;
    let flags = DACL_SECURITY_INFORMATION | security.protection_flag()?;
    write_file_dacl(&target, &merged, flags)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;
    use windows::Win32::Security::EqualSid;

    fn scratch(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-sbx-grant-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn icacls(path: &Path) -> String {
        let output = Command::new("icacls").arg(path).output().unwrap();
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    #[test]
    fn the_same_folder_always_derives_the_same_sid_and_other_folders_differ() {
        let first = WriteSid::for_path(Path::new(r"C:\Work\Repo")).unwrap();
        let again = WriteSid::for_path(Path::new(r"c:\work\repo\")).unwrap();
        let other = WriteSid::for_path(Path::new(r"C:\Work\Other")).unwrap();
        for (left, right) in [
            (first.capability_psid(), again.capability_psid()),
            (first.restricting_psid(), again.restricting_psid()),
        ] {
            assert!(unsafe { EqualSid(left, right) }.is_ok());
        }
        assert!(unsafe { EqualSid(first.capability_psid(), other.capability_psid()) }.is_err());
        assert!(unsafe { EqualSid(first.restricting_psid(), other.restricting_psid()) }.is_err());
    }

    #[test]
    fn the_restricting_sid_is_a_well_formed_domain_style_sid_built_from_the_capability_hash() {
        let capability: Vec<u8> = [1u8, 10, 0, 0, 0, 0, 0, 15]
            .into_iter()
            .chain((1u32..=10).flat_map(u32::to_le_bytes))
            .collect();
        let restricting = restricting_sid_from(&capability).unwrap();
        let expected: Vec<u8> = [1u8, 5, 0, 0, 0, 0, 0, 5]
            .into_iter()
            .chain([21u32, 7, 8, 9, 10].into_iter().flat_map(u32::to_le_bytes))
            .collect();
        assert_eq!(restricting, expected);
        assert!(restricting_sid_from(&[1, 2, 0, 0, 0, 0, 0, 15]).is_err());
    }

    #[test]
    fn a_long_path_still_derives_a_sid() {
        let long = format!(r"C:\{}", "segment\\".repeat(400));
        assert!(WriteSid::for_path(Path::new(&long)).is_ok());
    }

    #[test]
    fn removing_the_grant_takes_away_only_the_sandbox_entries() {
        let dir = scratch("revoke");
        let before = icacls(&dir);
        let sid = WriteSid::for_path(&dir).unwrap();
        ensure_write_access(&dir, &sid).unwrap();
        assert!(has_write_access(&dir, &sid).unwrap());
        remove_access(&dir, &sid.both()).unwrap();
        assert!(!has_write_access(&dir, &sid).unwrap());
        for trustee in sid.both() {
            assert!(!grants_trustee(&dir, trustee).unwrap());
        }
        assert_eq!(icacls(&dir), before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn granting_adds_one_inheritable_ace_keeps_existing_entries_and_sets_no_label() {
        let dir = scratch("once");
        let before = icacls(&dir);
        let sid = WriteSid::for_path(&dir).unwrap();
        assert!(!has_write_access(&dir, &sid).unwrap());
        ensure_write_access(&dir, &sid).unwrap();
        assert!(has_write_access(&dir, &sid).unwrap());
        let after = icacls(&dir);
        for line in before.lines().filter(|line| line.contains(":(")) {
            let entry = line.split_whitespace().last().unwrap_or_default();
            assert!(after.contains(entry), "{entry} missing from {after}");
        }
        assert!(!after.contains("Mandatory Label"), "{after}");
        ensure_write_access(&dir, &sid).unwrap();
        assert_eq!(icacls(&dir), after);
        let child = dir.join("child.txt");
        std::fs::write(&child, "x").unwrap();
        assert!(has_write_access(&child, &sid).unwrap());
        let _ = std::fs::remove_dir_all(dir);
    }
}
