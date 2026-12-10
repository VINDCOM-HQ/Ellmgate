use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::ptr::null_mut;

use anyhow::{Context, Result, bail};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
};
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, GetTokenInformation, PROTECTED_DACL_SECURITY_INFORMATION,
    TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

pub(crate) fn lock_exclusive(file: &std::fs::File) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{LOCKFILE_EXCLUSIVE_LOCK, LockFileEx};
    let mut overlapped: windows_sys::Win32::System::IO::OVERLAPPED = unsafe { std::mem::zeroed() };
    if unsafe {
        LockFileEx(
            file.as_raw_handle(),
            LOCKFILE_EXCLUSIVE_LOCK,
            0,
            u32::MAX,
            u32::MAX,
            &mut overlapped,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error())
            .context("could not lock the local storage key");
    }
    Ok(())
}

pub(crate) fn unlock(file: &std::fs::File) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
    let mut overlapped: windows_sys::Win32::System::IO::OVERLAPPED = unsafe { std::mem::zeroed() };
    if unsafe { UnlockFileEx(file.as_raw_handle(), 0, u32::MAX, u32::MAX, &mut overlapped) } == 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not unlock the local storage key");
    }
    Ok(())
}

const FILE_RENAME_FLAG_REPLACE_IF_EXISTS: u32 = 0x1;
const FILE_RENAME_FLAG_POSIX_SEMANTICS: u32 = 0x2;

pub(crate) fn rename_open_file(file: &std::fs::File, target: &Path) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_RENAME_INFO, FileRenameInfoEx, SetFileInformationByHandle,
    };

    let name: Vec<u16> = target.as_os_str().encode_wide().collect();
    if name.contains(&0) {
        bail!("invalid Windows storage path");
    }
    let name_bytes = name.len() * std::mem::size_of::<u16>();
    let size = std::mem::size_of::<FILE_RENAME_INFO>() + name_bytes;
    let mut buffer = vec![0u64; size.div_ceil(std::mem::size_of::<u64>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        (*info).Anonymous.Flags =
            FILE_RENAME_FLAG_REPLACE_IF_EXISTS | FILE_RENAME_FLAG_POSIX_SEMANTICS;
        (*info).RootDirectory = null_mut();
        (*info).FileNameLength = u32::try_from(name_bytes).context("storage path is too long")?;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast::<u16>(),
            name.len(),
        );
    }
    let size = u32::try_from(size).context("storage path is too long")?;
    crate::replace_retry::with_replace_retries(
        || {
            if unsafe {
                SetFileInformationByHandle(
                    file.as_raw_handle(),
                    FileRenameInfoEx,
                    buffer.as_ptr().cast(),
                    size,
                )
            } == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        },
        &crate::replace_retry::REPLACE_RETRY_DELAYS,
    )
    .context("could not replace protected local storage")
}

pub(crate) struct Token(pub(crate) HANDLE);

impl Drop for Token {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

pub(crate) struct LocalAllocation(pub(crate) *mut std::ffi::c_void);

impl Drop for LocalAllocation {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

pub(crate) fn current_user_sid() -> Result<String> {
    with_current_user(sid_to_string)
}

pub(crate) fn with_current_user<T>(
    read: impl FnOnce(windows_sys::Win32::Security::PSID) -> Result<T>,
) -> Result<T> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not identify the Windows storage owner");
    }
    let token = Token(token);
    let mut size = 0;
    unsafe {
        GetTokenInformation(token.0, TokenUser, null_mut(), 0, &mut size);
    }
    if size == 0 {
        bail!("could not read the Windows storage owner");
    }
    let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error())
            .context("could not read the Windows storage owner");
    }
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    read(user.User.Sid)
}

pub(crate) fn sid_to_string(sid: windows_sys::Win32::Security::PSID) -> Result<String> {
    if sid.is_null() {
        bail!("a Windows security identifier is missing");
    }
    let mut text = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not encode a Windows security identifier");
    }
    let allocation = LocalAllocation(text.cast());
    let mut length = 0;
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    let result = String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) })
        .context("invalid Windows security identifier");
    drop(allocation);
    result
}

fn restrict_handle(file: &std::fs::File, directory: bool) -> Result<()> {
    let sid = current_user_sid()?;
    let inherit = if directory { "OICI" } else { "" };
    apply_descriptor(
        file,
        &format!("D:P(A;{inherit};FA;;;{sid})(A;{inherit};FA;;;SY)"),
        false,
    )
}

fn apply_descriptor(file: &std::fs::File, sddl: &str, with_owner: bool) -> Result<()> {
    use windows_sys::Win32::Security::Authorization::{SE_FILE_OBJECT, SetSecurityInfo};
    use windows_sys::Win32::Security::{
        ACL, GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, OWNER_SECURITY_INFORMATION,
        PSID,
    };

    let descriptor: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
    let mut security = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            descriptor.as_ptr(),
            1,
            &mut security,
            null_mut(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error())
            .context("could not create private Windows storage permissions");
    }
    let allocation = LocalAllocation(security);
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl: *mut ACL = null_mut();
    if unsafe { GetSecurityDescriptorDacl(security, &mut present, &mut dacl, &mut defaulted) } == 0
        || present == 0
    {
        return Err(std::io::Error::last_os_error())
            .context("could not read private Windows storage permissions");
    }
    let mut owner: PSID = null_mut();
    let mut information = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
    if with_owner {
        if unsafe { GetSecurityDescriptorOwner(security, &mut owner, &mut defaulted) } == 0
            || owner.is_null()
        {
            return Err(std::io::Error::last_os_error())
                .context("could not read the Windows storage owner");
        }
        information |= OWNER_SECURITY_INFORMATION;
    }
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            information,
            owner,
            null_mut(),
            dacl,
            null_mut(),
        )
    };
    drop(allocation);
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not enforce private Windows storage permissions");
    }
    Ok(())
}

fn owner_of(file: &std::fs::File) -> Result<String> {
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{OWNER_SECURITY_INFORMATION, PSID};

    let mut owner: PSID = null_mut();
    let mut descriptor = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor,
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not read the owner of a local storage directory");
    }
    let allocation = LocalAllocation(descriptor);
    let result = sid_to_string(owner);
    drop(allocation);
    result
}

pub(crate) fn claim_private_log_directory(
    path: &Path,
    created: bool,
) -> Result<crate::layout::LogDirClaim> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL, WRITE_DAC, WRITE_OWNER,
    };

    let opened = std::fs::OpenOptions::new()
        .access_mode(READ_CONTROL | WRITE_DAC | WRITE_OWNER | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if !created && error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Ok(crate::layout::LogDirClaim::Foreign);
        }
        Err(error) => {
            return Err(error)
                .context("refusing the per-user log folder: this account cannot open it");
        }
    };
    reject_reparse_point(&file, true)?;
    let user = current_user_sid()?;
    if !created && owner_of(&file)? != user {
        return Ok(crate::layout::LogDirClaim::Foreign);
    }
    apply_descriptor(
        &file,
        &format!("O:{user}D:P(A;OICI;FA;;;{user})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"),
        true,
    )?;
    Ok(crate::layout::LogDirClaim::Claimed)
}

fn reject_reparse_point(file: &std::fs::File, directory: bool) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let metadata = file
        .metadata()
        .context("could not inspect a local storage path")?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        bail!("refusing a local storage reparse point");
    }
    if directory && !metadata.is_dir() {
        bail!("local storage path is not a directory");
    }
    if !directory && !metadata.is_file() {
        bail!("local storage entry is not a regular file");
    }
    Ok(())
}

pub(crate) fn open_private_directory(path: &Path) -> Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL, WRITE_DAC,
    };

    let file = std::fs::OpenOptions::new()
        .access_mode(READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .context("could not open a local storage directory")?;
    reject_reparse_point(&file, true)?;
    restrict_handle(&file, true)?;
    Ok(file)
}

pub(crate) fn create_private_file(path: &Path) -> Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_WRITE, READ_CONTROL, WRITE_DAC,
    };

    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC | DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .context("could not create an encrypted local storage file")?;
    reject_reparse_point(&file, false)?;
    restrict_handle(&file, false)?;
    Ok(file)
}

const ADMINISTRATORS_ONLY: &str = "O:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)";

pub(crate) fn create_administrators_only_file(path: &Path) -> Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_WRITE, READ_CONTROL, WRITE_DAC,
        WRITE_OWNER,
    };

    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC | WRITE_OWNER | DELETE)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .context("could not create an administrators-only file")?;
    let restricted = reject_reparse_point(&file, false)
        .and_then(|()| apply_descriptor(&file, ADMINISTRATORS_ONLY, true));
    if let Err(error) = restricted {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(error);
    }
    Ok(file)
}

pub(crate) fn open_private_lock_file(path: &Path) -> Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE, READ_CONTROL,
        WRITE_DAC,
    };

    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .context("could not open the local storage key lock")?;
    reject_reparse_point(&file, false)?;
    restrict_handle(&file, false)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_private_directory_cannot_be_renamed() {
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-private-hold-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        let held = root.join("held");
        std::fs::create_dir_all(&held).expect("dir");
        let handle = open_private_directory(&held).expect("open");
        assert!(std::fs::rename(&held, root.join("moved")).is_err());
        drop(handle);
        assert!(std::fs::rename(&held, root.join("moved")).is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }
    use windows_sys::Win32::Security::Authorization::ConvertSecurityDescriptorToStringSecurityDescriptorW;
    use windows_sys::Win32::Security::GetFileSecurityW;

    fn dacl_text(descriptor: *mut std::ffi::c_void) -> String {
        let mut text = null_mut();
        assert_ne!(
            unsafe {
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    null_mut(),
                )
            },
            0
        );
        let allocation = LocalAllocation(text.cast());
        let mut length = 0;
        while unsafe { *text.add(length) } != 0 {
            length += 1;
        }
        let result =
            String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).unwrap();
        drop(allocation);
        result
    }

    fn owner_trustee() -> String {
        let sid = current_user_sid().unwrap();
        let source: Vec<u16> = format!("D:P(A;;FA;;;{sid})")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut descriptor = null_mut();
        assert_ne!(
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    source.as_ptr(),
                    1,
                    &mut descriptor,
                    null_mut(),
                )
            },
            0
        );
        let allocation = LocalAllocation(descriptor);
        let rendered = dacl_text(descriptor);
        drop(allocation);
        let trustee = rendered
            .rsplit_once(";;;")
            .and_then(|(_, tail)| tail.strip_suffix(')'))
            .unwrap_or_else(|| panic!("{rendered}"))
            .to_owned();
        assert!(!trustee.is_empty(), "{rendered}");
        assert_ne!(trustee, "SY", "{rendered}");
        trustee
    }

    fn file_dacl(path: &Path) -> String {
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut size = 0;
        unsafe {
            GetFileSecurityW(
                path.as_ptr(),
                DACL_SECURITY_INFORMATION,
                null_mut(),
                0,
                &mut size,
            );
        }
        assert!(size > 0);
        let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        assert_ne!(
            unsafe {
                GetFileSecurityW(
                    path.as_ptr(),
                    DACL_SECURITY_INFORMATION,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut size,
                )
            },
            0
        );
        dacl_text(buffer.as_mut_ptr().cast())
    }

    #[test]
    fn an_administrators_only_file_is_owned_by_administrators_or_not_left_behind() {
        let mut random = [0u8; 12];
        getrandom::getrandom(&mut random).unwrap();
        let dir = std::env::temp_dir().join(format!("ellmgate-admin-acl-{}", hex::encode(random)));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("credential");
        let elevated = crate::machine_trust::is_elevated().unwrap();
        match create_administrators_only_file(&file) {
            Ok(handle) => {
                assert!(elevated);
                drop(handle);
                let opened = std::fs::File::open(&file).unwrap();
                assert_eq!(owner_of(&opened).unwrap(), "S-1-5-32-544");
                drop(opened);
                let sddl = file_dacl(&file);
                assert!(sddl.starts_with("D:P"), "{sddl}");
                assert!(sddl.contains(";;;BA)"), "{sddl}");
                assert!(sddl.contains(";;;SY)"), "{sddl}");
                assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
            }
            Err(_) => {
                assert!(!elevated);
                assert!(!file.exists());
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn permissions_are_protected_and_allow_only_owner_and_system() {
        let owner = owner_trustee();
        let mut random = [0u8; 12];
        getrandom::getrandom(&mut random).unwrap();
        let dir = std::env::temp_dir().join(format!("ellmgate-acl-{}", hex::encode(random)));
        std::fs::create_dir(&dir).unwrap();
        drop(open_private_directory(&dir).unwrap());
        let file = dir.join("record");
        drop(create_private_file(&file).unwrap());
        for path in [&dir, &file] {
            let sddl = file_dacl(path);
            assert!(sddl.starts_with("D:P"), "{sddl}");
            assert!(sddl.contains(&format!(";;;{owner})")), "{sddl}");
            assert!(sddl.contains(";;;SY)"), "{sddl}");
            assert_eq!(sddl.matches("(A;").count(), 2, "{sddl}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
