use std::ffi::OsStr;
use std::fs::File;
use std::io::Read;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;

use anyhow::{Context, Result, bail};
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, HANDLE};
use windows_sys::Win32::Security::Authorization::{
    GetSecurityInfo, SE_FILE_OBJECT, SE_OBJECT_TYPE, SE_REGISTRY_KEY,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, AclSizeInformation,
    DACL_SECURITY_INFORMATION, GetAce, GetAclInformation, INHERIT_ONLY_ACE,
    OWNER_SECURITY_INFORMATION, PSID,
};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY, REG_DWORD, REG_SZ, RegCloseKey,
    RegOpenKeyExW, RegQueryValueExW,
};

use super::{PolicyValue, PolicyValues, bounded};
use crate::windows_acl::{LocalAllocation, sid_to_string};

const TRUSTED_OWNERS: [&str; 3] = [
    "S-1-5-18",
    "S-1-5-32-544",
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
];
const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
const DENIED_ACE_TYPES: [u8; 4] = [1, 6, 10, 12];
const DELETE: u32 = 0x0001_0000;
const WRITE_DAC: u32 = 0x0004_0000;
const WRITE_OWNER: u32 = 0x0008_0000;
const MAXIMUM_ALLOWED: u32 = 0x0200_0000;
const GENERIC_ALL: u32 = 0x1000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const FILE_WRITE_DATA: u32 = 0x0002;
const FILE_APPEND_DATA: u32 = 0x0004;
const FILE_WRITE_EA: u32 = 0x0010;
const FILE_DELETE_CHILD: u32 = 0x0040;
const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
const KEY_SET_VALUE: u32 = 0x0002;
const KEY_CREATE_SUB_KEY: u32 = 0x0004;
const KEY_CREATE_LINK: u32 = 0x0020;
const CONTROL_RIGHTS: u32 =
    DELETE | WRITE_DAC | WRITE_OWNER | MAXIMUM_ALLOWED | GENERIC_ALL | GENERIC_WRITE;
const MAX_POLICY_VALUE_BYTES: u32 = 16 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Scope {
    Ancestor,
    Parent,
    File,
    RegistryKey,
}

impl Scope {
    fn dangerous(self) -> u32 {
        match self {
            Self::Ancestor => CONTROL_RIGHTS | FILE_DELETE_CHILD,
            Self::Parent | Self::File => {
                CONTROL_RIGHTS
                    | FILE_WRITE_DATA
                    | FILE_APPEND_DATA
                    | FILE_WRITE_EA
                    | FILE_DELETE_CHILD
                    | FILE_WRITE_ATTRIBUTES
            }
            Self::RegistryKey => {
                CONTROL_RIGHTS | KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_CREATE_LINK
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum AceKind {
    Allow,
    Deny,
    Other,
}

#[derive(Clone, Debug)]
pub(super) struct Ace {
    pub(super) kind: AceKind,
    pub(super) inherit_only: bool,
    pub(super) mask: u32,
    pub(super) sid: String,
}

pub(super) fn trusted(sid: &str) -> bool {
    TRUSTED_OWNERS.contains(&sid)
}

pub(super) fn evaluate(owner: &str, dacl: Option<&[Ace]>, scope: Scope) -> Result<()> {
    if !trusted(owner) {
        bail!("a machine-scope object is not owned by SYSTEM or Administrators");
    }
    let Some(aces) = dacl else {
        bail!("a machine-scope object has no access control list");
    };
    for ace in aces.iter().filter(|ace| !ace.inherit_only) {
        match ace.kind {
            AceKind::Deny => {}
            AceKind::Other => {
                bail!("a machine-scope object has an access rule that cannot be verified")
            }
            AceKind::Allow if trusted(&ace.sid) => {}
            AceKind::Allow if ace.mask & scope.dangerous() != 0 => {
                bail!("a machine-scope object is writable by a non-administrator")
            }
            AceKind::Allow => {}
        }
    }
    Ok(())
}

struct Descriptor(*mut std::ffi::c_void);

impl Drop for Descriptor {
    fn drop(&mut self) {
        drop(LocalAllocation(self.0));
    }
}

fn read_aces(dacl: *mut ACL) -> Result<Vec<Ace>> {
    let mut size = ACL_SIZE_INFORMATION::default();
    if unsafe {
        GetAclInformation(
            dacl,
            std::ptr::addr_of_mut!(size).cast(),
            u32::try_from(std::mem::size_of::<ACL_SIZE_INFORMATION>())
                .context("invalid access control list size")?,
            AclSizeInformation,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error())
            .context("could not read a machine-scope access control list");
    }
    let mut aces = Vec::with_capacity(size.AceCount as usize);
    for index in 0..size.AceCount {
        let mut raw = null_mut();
        if unsafe { GetAce(dacl, index, &mut raw) } == 0 || raw.is_null() {
            return Err(std::io::Error::last_os_error())
                .context("could not read a machine-scope access rule");
        }
        let header = unsafe { &*raw.cast::<ACE_HEADER>() };
        let inherit_only = u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0;
        let (kind, mask, sid) = if header.AceType == ACCESS_ALLOWED_ACE_TYPE {
            let allowed = raw.cast::<ACCESS_ALLOWED_ACE>();
            let sid: PSID = unsafe { std::ptr::addr_of_mut!((*allowed).SidStart) }.cast();
            (
                AceKind::Allow,
                unsafe { (*allowed).Mask },
                sid_to_string(sid)?,
            )
        } else if DENIED_ACE_TYPES.contains(&header.AceType) {
            (AceKind::Deny, 0, String::new())
        } else {
            (AceKind::Other, 0, String::new())
        };
        aces.push(Ace {
            kind,
            inherit_only,
            mask,
            sid,
        });
    }
    Ok(aces)
}

pub(super) struct SecuritySummary {
    pub(super) owner: String,
    pub(super) aces: Option<Vec<Ace>>,
    pub(super) dacl_protected: bool,
}

pub(super) fn security_of(handle: HANDLE, object: SE_OBJECT_TYPE) -> Result<SecuritySummary> {
    use windows_sys::Win32::Security::{GetSecurityDescriptorControl, SE_DACL_PROTECTED};

    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut descriptor = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            handle,
            object,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not read machine-scope permissions");
    }
    let descriptor = Descriptor(descriptor);
    let mut control = 0u16;
    let mut revision = 0u32;
    if unsafe { GetSecurityDescriptorControl(descriptor.0, &mut control, &mut revision) } == 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not read machine-scope permissions");
    }
    let summary = SecuritySummary {
        owner: sid_to_string(owner)?,
        aces: if dacl.is_null() {
            None
        } else {
            Some(read_aces(dacl)?)
        },
        dacl_protected: control & SE_DACL_PROTECTED != 0,
    };
    drop(descriptor);
    Ok(summary)
}

pub(super) fn check_handle(handle: HANDLE, object: SE_OBJECT_TYPE, scope: Scope) -> Result<()> {
    let summary = security_of(handle, object)?;
    evaluate(&summary.owner, summary.aces.as_deref(), scope)
}

pub(super) fn reject_reparse_point(file: &File, directory: bool) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let metadata = file
        .metadata()
        .context("could not inspect a machine-scope path")?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        bail!("refusing a reparse point on a machine-scope path");
    }
    if metadata.is_dir() != directory {
        bail!("a machine-scope path has an unexpected file type");
    }
    Ok(())
}

pub(super) fn open(path: &Path, directory: bool) -> Result<Option<File>> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
        FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL,
    };

    let (access, share, flags) = if directory {
        (
            READ_CONTROL | FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
        )
    } else {
        (
            READ_CONTROL | FILE_READ_ATTRIBUTES | FILE_READ_DATA,
            FILE_SHARE_READ,
            FILE_FLAG_OPEN_REPARSE_POINT,
        )
    };
    match std::fs::OpenOptions::new()
        .access_mode(access)
        .share_mode(share)
        .custom_flags(flags)
        .open(path)
    {
        Ok(file) => Ok(Some(file)),
        Err(error)
            if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32)
                || error.raw_os_error() == Some(ERROR_PATH_NOT_FOUND as i32) =>
        {
            Ok(None)
        }
        Err(error) => Err(error).context("could not open a machine-scope path"),
    }
}

pub(super) fn open_checked(path: &Path, directory: bool, scope: Scope) -> Result<Option<File>> {
    let Some(file) = open(path, directory)? else {
        return Ok(None);
    };
    reject_reparse_point(&file, directory)?;
    check_handle(file.as_raw_handle(), SE_FILE_OBJECT, scope)?;
    Ok(Some(file))
}

const DRIVE_FIXED: u32 = 3;

pub(super) fn require_local_fixed_volume(path: &Path) -> Result<()> {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

    let local = matches!(
        path.components().next(),
        Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    );
    if !local {
        bail!("a machine-scope path must be on a local fixed volume");
    }
    let root: Vec<u16> = volume_root(path)?
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
        bail!("a machine-scope path must be on a local fixed volume");
    }
    Ok(())
}

fn known_folder(folder: &windows_sys::core::GUID, description: &str) -> Result<PathBuf> {
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::SHGetKnownFolderPath;

    let mut raw = null_mut();
    let status = unsafe { SHGetKnownFolderPath(folder, 0, null_mut(), &mut raw) };
    if status != 0 || raw.is_null() {
        if !raw.is_null() {
            unsafe { CoTaskMemFree(raw.cast()) };
        }
        bail!("the {description} folder could not be located");
    }
    let mut length = 0;
    while unsafe { *raw.add(length) } != 0 {
        length += 1;
    }
    let text = String::from_utf16(unsafe { std::slice::from_raw_parts(raw, length) });
    unsafe { CoTaskMemFree(raw.cast()) };
    let path = PathBuf::from(
        text.with_context(|| format!("the {description} folder path is not valid text"))?,
    );
    if !path.is_absolute() {
        bail!("the {description} folder is not an absolute path");
    }
    Ok(path)
}

pub(super) fn program_data_dir() -> Result<PathBuf> {
    let path = known_folder(
        &windows_sys::Win32::UI::Shell::FOLDERID_ProgramData,
        "ProgramData",
    )?;
    require_local_fixed_volume(&path)?;
    Ok(path)
}

pub(super) fn local_app_data_dir() -> Result<PathBuf> {
    Ok(profile_dir()?.join("AppData").join("Local"))
}

pub(super) fn profile_dir() -> Result<PathBuf> {
    use windows_sys::Win32::Security::TOKEN_QUERY;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Shell::GetUserProfileDirectoryW;

    let mut raw = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
        bail!("the user profile folder could not be located");
    }
    let token = crate::windows_acl::Token(raw);
    let mut size = 0u32;
    unsafe { GetUserProfileDirectoryW(token.0, null_mut(), &mut size) };
    let mut buffer = vec![0u16; size.max(1) as usize];
    if unsafe { GetUserProfileDirectoryW(token.0, buffer.as_mut_ptr(), &mut size) } == 0 {
        bail!("the user profile folder could not be located");
    }
    let length = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    let text = String::from_utf16(&buffer[..length])
        .context("the user profile folder path is not valid text")?;
    let path = PathBuf::from(text);
    if !path.is_absolute() {
        bail!("the user profile folder is not an absolute path");
    }
    Ok(path)
}

pub(super) fn volume_root(path: &Path) -> Result<PathBuf> {
    let mut root = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::Prefix(prefix) => root.push(prefix.as_os_str()),
            std::path::Component::RootDir => {
                root.push(component.as_os_str());
                return Ok(root);
            }
            _ => break,
        }
    }
    bail!("a machine-scope path must start at a volume root")
}

pub(super) fn read(path: &Path, names: &[&OsStr], max_bytes: u64) -> Result<Option<Vec<u8>>> {
    let Some((file_name, parents)) = names.split_last() else {
        bail!("a machine-scope path must name a file");
    };
    let mut current = volume_root(path)?;
    let mut held = Vec::with_capacity(names.len());
    let root_scope = if parents.is_empty() {
        Scope::Parent
    } else {
        Scope::Ancestor
    };
    let Some(root) = open_checked(&current, true, root_scope)? else {
        bail!("the volume root could not be opened");
    };
    held.push(root);
    for (index, name) in parents.iter().enumerate() {
        current.push(name);
        let scope = if index + 1 == parents.len() {
            Scope::Parent
        } else {
            Scope::Ancestor
        };
        let Some(dir) = open_checked(&current, true, scope)? else {
            return Ok(None);
        };
        held.push(dir);
    }
    current.push(file_name);
    let Some(file) = open_checked(&current, false, Scope::File)? else {
        return Ok(None);
    };
    let size = file
        .metadata()
        .context("could not inspect a machine-scope file")?
        .len();
    if size > max_bytes {
        bail!("a machine-scope file is too large");
    }
    let mut bytes = Vec::new();
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .context("could not read a machine-scope file")?;
    drop(held);
    bounded(bytes, max_bytes).map(Some)
}

fn wide(value: &str) -> Result<Vec<u16>> {
    let encoded: Vec<u16> = value.encode_utf16().collect();
    if encoded.contains(&0) {
        bail!("invalid machine policy name");
    }
    Ok(encoded.into_iter().chain(Some(0)).collect())
}

pub(super) struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            RegCloseKey(self.0);
        }
    }
}

fn query_value(key: &Key, name: &str) -> Result<Option<PolicyValue>> {
    let name = wide(name)?;
    let mut kind = 0u32;
    let mut size = 0u32;
    let status = unsafe {
        RegQueryValueExW(
            key.0,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            null_mut(),
            &mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not read a machine policy value");
    }
    if size > MAX_POLICY_VALUE_BYTES {
        bail!("a machine policy value is too large");
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2).max(1)];
    let mut written = size;
    let status = unsafe {
        RegQueryValueExW(
            key.0,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            buffer.as_mut_ptr().cast(),
            &mut written,
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not read a machine policy value");
    }
    match kind {
        REG_SZ => {
            let units = (written as usize / 2).min(buffer.len());
            let text = &buffer[..units];
            let end = text
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(text.len());
            String::from_utf16(&text[..end])
                .map(|value| Some(PolicyValue::Text(value)))
                .context("a machine policy value is not valid text")
        }
        REG_DWORD if written == 4 => {
            let low = u32::from(buffer[0]);
            let high = u32::from(buffer.get(1).copied().unwrap_or(0));
            Ok(Some(PolicyValue::Number(low | (high << 16))))
        }
        _ => bail!("a machine policy value has an unsupported type"),
    }
}

const REG_OPTION_OPEN_LINK: u32 = 0x8;
const SYMBOLIC_LINK_VALUE: &str = "SymbolicLinkValue";

fn is_symbolic_link(key: &Key) -> Result<bool> {
    let name = wide(SYMBOLIC_LINK_VALUE)?;
    let mut kind = 0u32;
    let mut size = 0u32;
    let status = unsafe {
        RegQueryValueExW(
            key.0,
            name.as_ptr(),
            std::ptr::null(),
            &mut kind,
            null_mut(),
            &mut size,
        )
    };
    Ok(status != ERROR_FILE_NOT_FOUND)
}

pub(super) fn open_policy_key(root: HKEY, subkey: &str) -> Result<Option<Key>> {
    let path = wide(subkey)?;
    let mut raw: HKEY = null_mut();
    let status = unsafe {
        RegOpenKeyExW(
            root,
            path.as_ptr(),
            REG_OPTION_OPEN_LINK,
            KEY_READ | KEY_WOW64_64KEY,
            &mut raw,
        )
    };
    if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
        return Ok(None);
    }
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32))
            .context("could not open the machine policy key");
    }
    let key = Key(raw);
    if is_symbolic_link(&key)? {
        bail!("the machine policy key is a registry symbolic link");
    }
    check_handle(key.0, SE_REGISTRY_KEY, Scope::RegistryKey)?;
    Ok(Some(key))
}

pub(super) fn read_policy(subkey: &str, names: &[&str]) -> Result<Option<PolicyValues>> {
    let Some(key) = open_policy_key(HKEY_LOCAL_MACHINE, subkey)? else {
        return Ok(None);
    };
    let mut values = PolicyValues::new();
    for name in names {
        if let Some(value) = query_value(&key, name)? {
            values.insert((*name).to_string(), value);
        }
    }
    Ok(Some(values))
}
