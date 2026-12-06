mod acl;
mod sid;
#[cfg(test)]
mod windows_security_tests;

use std::fs::File;
use std::os::windows::io::AsRawHandle;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::Authorization::{SE_FILE_OBJECT, SetSecurityInfo};
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, GetTokenInformation, PROTECTED_DACL_SECURITY_INFORMATION,
    TOKEN_USER, TokenUser,
};

use crate::error::{StoreError, StoreResult};
use acl::Dacl;
use sid::Sid;

const CURRENT_PROCESS_TOKEN_PSEUDO_HANDLE: usize = usize::MAX - 3;
const TOKEN_USER_BUFFER_WORDS: usize = 16;

fn owner_unreadable() -> StoreError {
    StoreError::Io("could not read the store owner".to_owned())
}

fn current_process_token() -> HANDLE {
    std::ptr::without_provenance_mut(CURRENT_PROCESS_TOKEN_PSEUDO_HANDLE)
}

pub(crate) fn current_user() -> StoreResult<Sid> {
    let mut buffer = [0u64; TOKEN_USER_BUFFER_WORDS];
    let capacity = u32::try_from(std::mem::size_of_val(&buffer)).map_err(|_| owner_unreadable())?;
    let address = buffer.as_ptr().addr();
    let mut returned = 0u32;
    let status = unsafe {
        GetTokenInformation(
            current_process_token(),
            TokenUser,
            buffer.as_mut_ptr().cast(),
            capacity,
            &mut returned,
        )
    };
    if status == 0 {
        return Err(StoreError::Io(format!(
            "could not read the store owner: {}",
            std::io::Error::last_os_error()
        )));
    }
    let bytes: Vec<u8> = buffer.iter().flat_map(|word| word.to_ne_bytes()).collect();
    let returned = usize::try_from(returned).map_err(|_| owner_unreadable())?;
    sid::user_sid_from_token_user(&bytes, address, returned, std::mem::size_of::<TOKEN_USER>())
}

pub(crate) fn restrict_handle(file: &File, directory: bool) -> StoreResult<()> {
    let dacl = Dacl::owner_only(&current_user()?, &Sid::local_system()?, directory)?;
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            dacl.as_ptr(),
            null(),
        )
    };
    if status != 0 {
        return Err(StoreError::Io(format!(
            "could not enforce private store permissions: {}",
            std::io::Error::from_raw_os_error(status as i32)
        )));
    }
    Ok(())
}
