use std::mem::{offset_of, size_of};
use std::ptr::null_mut;

use anyhow::{Context, Result, bail};
use windows_sys::Win32::Foundation::{HANDLE, LUID};
use windows_sys::Win32::Security::{
    GetTokenInformation, LUID_AND_ATTRIBUTES, SID, SID_AND_ATTRIBUTES, TOKEN_ELEVATION,
    TOKEN_GROUPS, TOKEN_INFORMATION_CLASS, TOKEN_MANDATORY_LABEL, TOKEN_PRIVILEGES, TOKEN_QUERY,
    TokenElevation, TokenElevationType, TokenElevationTypeDefault, TokenElevationTypeFull,
    TokenElevationTypeLimited, TokenGroups, TokenIntegrityLevel, TokenPrivileges,
};
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RegGetValueW};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use super::{ElevationType, Facts, TokenGroup, WindowsFacts};
use crate::windows_acl::{Token, current_user_sid, sid_to_string};

const GROUP_ENABLED: u32 = 0x4;
const UAC_POLICY_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SidEntry {
    sid: usize,
    attributes: u32,
}

fn bytes_at<const N: usize>(buffer: &[u8], offset: usize) -> Option<[u8; N]> {
    buffer.get(offset..offset.checked_add(N)?)?.try_into().ok()
}

fn u32_at(buffer: &[u8], offset: usize) -> Option<u32> {
    bytes_at(buffer, offset).map(u32::from_ne_bytes)
}

fn i32_at(buffer: &[u8], offset: usize) -> Option<i32> {
    bytes_at(buffer, offset).map(i32::from_ne_bytes)
}

fn address_at(buffer: &[u8], offset: usize) -> Option<usize> {
    bytes_at(buffer, offset).map(usize::from_ne_bytes)
}

fn sid_offset(buffer: &[u8], address: usize) -> Option<usize> {
    let offset = address.checked_sub(buffer.as_ptr().addr())?;
    let sub_authorities = *buffer.get(offset.checked_add(offset_of!(SID, SubAuthorityCount))?)?;
    let length = usize::from(sub_authorities)
        .checked_mul(size_of::<u32>())?
        .checked_add(offset_of!(SID, SubAuthority))?;
    (offset.checked_add(length)? <= buffer.len()).then_some(offset)
}

fn entry_offsets(
    buffer: &[u8],
    count_at: usize,
    first: usize,
    stride: usize,
) -> Option<Vec<usize>> {
    let count = usize::try_from(u32_at(buffer, count_at)?).ok()?;
    let end = count.checked_mul(stride)?.checked_add(first)?;
    if end > buffer.len() {
        return None;
    }
    (0..count)
        .map(|index| first.checked_add(index.checked_mul(stride)?))
        .collect()
}

fn sid_entry(buffer: &[u8], entry: usize) -> Option<SidEntry> {
    let address = address_at(
        buffer,
        entry.checked_add(offset_of!(SID_AND_ATTRIBUTES, Sid))?,
    )?;
    Some(SidEntry {
        sid: sid_offset(buffer, address)?,
        attributes: u32_at(
            buffer,
            entry.checked_add(offset_of!(SID_AND_ATTRIBUTES, Attributes))?,
        )?,
    })
}

fn luid_at(buffer: &[u8], entry: usize) -> Option<LUID> {
    let luid = entry.checked_add(offset_of!(LUID_AND_ATTRIBUTES, Luid))?;
    Some(LUID {
        LowPart: u32_at(buffer, luid.checked_add(offset_of!(LUID, LowPart))?)?,
        HighPart: i32_at(buffer, luid.checked_add(offset_of!(LUID, HighPart))?)?,
    })
}

fn group_entries(buffer: &[u8]) -> Option<Vec<SidEntry>> {
    entry_offsets(
        buffer,
        offset_of!(TOKEN_GROUPS, GroupCount),
        offset_of!(TOKEN_GROUPS, Groups),
        size_of::<SID_AND_ATTRIBUTES>(),
    )?
    .into_iter()
    .map(|entry| sid_entry(buffer, entry))
    .collect()
}

fn privilege_luids(buffer: &[u8]) -> Option<Vec<LUID>> {
    entry_offsets(
        buffer,
        offset_of!(TOKEN_PRIVILEGES, PrivilegeCount),
        offset_of!(TOKEN_PRIVILEGES, Privileges),
        size_of::<LUID_AND_ATTRIBUTES>(),
    )?
    .into_iter()
    .map(|entry| luid_at(buffer, entry))
    .collect()
}

fn elevation_kind(buffer: &[u8]) -> ElevationType {
    let raw = i32_at(buffer, 0);
    if raw == Some(TokenElevationTypeDefault) {
        ElevationType::Default
    } else if raw == Some(TokenElevationTypeFull) {
        ElevationType::Full
    } else if raw == Some(TokenElevationTypeLimited) {
        ElevationType::Limited
    } else {
        ElevationType::Unknown
    }
}

fn elevated(buffer: &[u8]) -> Option<bool> {
    u32_at(buffer, offset_of!(TOKEN_ELEVATION, TokenIsElevated)).map(|flag| flag != 0)
}

fn label_sid(buffer: &[u8]) -> Option<usize> {
    sid_entry(buffer, offset_of!(TOKEN_MANDATORY_LABEL, Label)).map(|entry| entry.sid)
}

fn sid_text(buffer: &[u8], offset: usize) -> Result<String> {
    let sid = buffer
        .get(offset..)
        .context("the security identifier lies outside the token information")?;
    sid_to_string(sid.as_ptr().cast_mut().cast())
}

fn token_information(token: HANDLE, class: TOKEN_INFORMATION_CLASS) -> Result<Vec<u8>> {
    let mut size = 0u32;
    unsafe { GetTokenInformation(token, class, null_mut(), 0, &mut size) };
    if size == 0 {
        bail!("the process token information could not be sized");
    }
    let mut buffer = vec![0u8; size as usize];
    let read =
        unsafe { GetTokenInformation(token, class, buffer.as_mut_ptr().cast(), size, &mut size) };
    if read == 0 {
        return Err(std::io::Error::last_os_error()).context("could not read the process token");
    }
    Ok(buffer)
}

fn groups(token: HANDLE) -> Result<Vec<TokenGroup>> {
    let buffer = token_information(token, TokenGroups)?;
    group_entries(&buffer)
        .context("the token groups are truncated")?
        .iter()
        .map(|group| {
            Ok(TokenGroup {
                sid: sid_text(&buffer, group.sid)?,
                enabled: group.attributes & GROUP_ENABLED != 0,
            })
        })
        .collect()
}

fn privileges(token: HANDLE) -> Result<Vec<u32>> {
    let buffer = token_information(token, TokenPrivileges)?;
    Ok(privilege_luids(&buffer)
        .context("the token privileges are truncated")?
        .iter()
        .filter(|luid| luid.HighPart == 0)
        .map(|luid| luid.LowPart)
        .collect())
}

fn elevation_type(token: HANDLE) -> Result<ElevationType> {
    token_information(token, TokenElevationType).map(|buffer| elevation_kind(&buffer))
}

fn token_elevated(token: HANDLE) -> Result<bool> {
    let buffer = token_information(token, TokenElevation)?;
    elevated(&buffer).context("the token elevation is truncated")
}

fn integrity_rid(token: HANDLE) -> Option<u32> {
    let buffer = token_information(token, TokenIntegrityLevel).ok()?;
    let text = sid_text(&buffer, label_sid(&buffer)?).ok()?;
    text.strip_prefix("S-1-16-")?.parse().ok()
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn uac_value(name: &str) -> Option<u32> {
    let key = wide(UAC_POLICY_KEY);
    let value = wide(name);
    let mut data = 0u32;
    let mut size = size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            std::ptr::addr_of_mut!(data).cast(),
            &mut size,
        )
    };
    (status == 0).then_some(data)
}

fn silent_elevation() -> Option<bool> {
    let prompt = uac_value("ConsentPromptBehaviorAdmin")?;
    Some(prompt == 0 || uac_value("EnableLUA") == Some(0))
}

fn collect() -> Result<WindowsFacts> {
    let mut raw = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
        return Err(std::io::Error::last_os_error()).context("could not open the process token");
    }
    let token = Token(raw);
    let elevation_type = elevation_type(token.0)?;
    Ok(WindowsFacts {
        user_sid: current_user_sid()?,
        groups: groups(token.0)?,
        elevation_type,
        token_elevated: token_elevated(token.0)?,
        integrity_rid: integrity_rid(token.0),
        privileges: privileges(token.0)?,
        silent_elevation: (elevation_type == ElevationType::Limited)
            .then(silent_elevation)
            .flatten(),
    })
}

pub(super) fn facts() -> Facts {
    collect().map_or(Facts::Failed, Facts::Windows)
}

#[cfg(test)]
#[path = "privilege_windows_tests.rs"]
mod tests;
