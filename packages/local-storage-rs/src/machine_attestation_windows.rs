use std::ptr::{null, null_mut};

use anyhow::Result;
use windows_sys::Win32::Foundation::{NTE_BAD_KEYSET, NTE_EXISTS, NTE_NO_KEY};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::Cryptography::{
    BCRYPT_ECCKEY_BLOB, BCRYPT_ECCPUBLIC_BLOB, BCRYPT_ECDSA_P256_ALGORITHM,
    BCRYPT_ECDSA_PUBLIC_P256_MAGIC, MS_KEY_STORAGE_PROVIDER, MS_PLATFORM_CRYPTO_PROVIDER,
    NCRYPT_ALLOW_SIGNING_FLAG, NCRYPT_EXPORT_POLICY_PROPERTY, NCRYPT_KEY_HANDLE,
    NCRYPT_KEY_USAGE_PROPERTY, NCRYPT_MACHINE_KEY_FLAG, NCRYPT_PROV_HANDLE,
    NCRYPT_SECURITY_DESCR_PROPERTY, NCRYPT_SILENT_FLAG, NCryptCreatePersistedKey, NCryptDeleteKey,
    NCryptExportKey, NCryptFinalizeKey, NCryptFreeObject, NCryptGetProperty, NCryptOpenKey,
    NCryptOpenStorageProvider, NCryptSetProperty, NCryptSignHash,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, AclSizeInformation,
    DACL_SECURITY_INFORMATION, GetAce, GetAclInformation, GetSecurityDescriptorControl,
    GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, INHERIT_ONLY_ACE,
    OWNER_SECURITY_INFORMATION, PSID, SE_DACL_PROTECTED,
};
use windows_sys::core::{HRESULT, PCWSTR};

use super::{
    COORDINATE_BYTES, CreatedMak, MAK_SECURITY_SDDL, MakAce, MakError, MakPublicPoint, MakStore,
    SIGNATURE_BYTES, dacl_is_expected, owner_is_expected,
};
use crate::windows_acl::{LocalAllocation, current_user_sid, sid_to_string};

const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
const ECC_HEADER_BYTES: usize = std::mem::size_of::<BCRYPT_ECCKEY_BLOB>();
const PUBLIC_BLOB_BYTES: usize = ECC_HEADER_BYTES + 2 * COORDINATE_BYTES;
const MAX_DESCRIPTOR_BYTES: u32 = 64 * 1024;
const SECURITY_INFORMATION: u32 = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
const FACILITY_WIN32_HRESULT: u32 = 0x8007_0000;

struct Provider(NCRYPT_PROV_HANDLE);

impl Drop for Provider {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe { NCryptFreeObject(self.0) };
        }
    }
}

struct Key(NCRYPT_KEY_HANDLE);

impl Drop for Key {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe { NCryptFreeObject(self.0) };
        }
    }
}

impl Key {
    fn delete(self, store: MakStore) -> Result<(), MakError> {
        let status = unsafe { NCryptDeleteKey(self.0, delete_flags(store)) };
        if status == 0 {
            std::mem::forget(self);
            return Ok(());
        }
        Err(os("NCryptDeleteKey", status))
    }
}

fn delete_flags(store: MakStore) -> u32 {
    match store {
        MakStore::Platform => 0,
        MakStore::Software => NCRYPT_SILENT_FLAG,
    }
}

fn os(operation: &'static str, status: HRESULT) -> MakError {
    MakError::Os { operation, status }
}

fn check(operation: &'static str, status: HRESULT) -> Result<(), MakError> {
    if status == 0 {
        Ok(())
    } else {
        Err(os(operation, status))
    }
}

fn hresult_from_win32(code: i32) -> HRESULT {
    match u32::try_from(code) {
        Ok(0) | Err(_) => code,
        Ok(positive) => {
            i32::from_ne_bytes(((positive & 0xFFFF) | FACILITY_WIN32_HRESULT).to_ne_bytes())
        }
    }
}

fn last_os_hresult() -> HRESULT {
    hresult_from_win32(std::io::Error::last_os_error().raw_os_error().unwrap_or(-1))
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn provider_name(store: MakStore) -> PCWSTR {
    match store {
        MakStore::Platform => MS_PLATFORM_CRYPTO_PROVIDER,
        MakStore::Software => MS_KEY_STORAGE_PROVIDER,
    }
}

fn open_provider(store: MakStore) -> Result<Provider, MakError> {
    let mut handle: NCRYPT_PROV_HANDLE = 0;
    let status = unsafe { NCryptOpenStorageProvider(&mut handle, provider_name(store), 0) };
    check("NCryptOpenStorageProvider", status)?;
    Ok(Provider(handle))
}

fn open_key(store: MakStore, name: &[u16]) -> Result<Key, MakError> {
    let provider = open_provider(store)?;
    let mut handle: NCRYPT_KEY_HANDLE = 0;
    let status = unsafe {
        NCryptOpenKey(
            provider.0,
            &mut handle,
            name.as_ptr(),
            0,
            NCRYPT_MACHINE_KEY_FLAG | NCRYPT_SILENT_FLAG,
        )
    };
    if status == NTE_BAD_KEYSET || status == NTE_NO_KEY {
        return Err(MakError::NotFound);
    }
    check("NCryptOpenKey", status)?;
    Ok(Key(handle))
}

fn set_dword(key: &Key, property: PCWSTR, value: u32) -> Result<(), MakError> {
    let bytes = value.to_le_bytes();
    let status = unsafe {
        NCryptSetProperty(
            key.0,
            property,
            bytes.as_ptr(),
            bytes.len() as u32,
            NCRYPT_SILENT_FLAG,
        )
    };
    check("NCryptSetProperty", status)
}

fn get_dword(key: &Key, property: PCWSTR) -> Result<u32, MakError> {
    let mut bytes = [0u8; 4];
    let mut written = 0u32;
    let status = unsafe {
        NCryptGetProperty(
            key.0,
            property,
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            &mut written,
            0,
        )
    };
    check("NCryptGetProperty", status)?;
    if written as usize != bytes.len() {
        return Err(MakError::AccessMismatch);
    }
    Ok(u32::from_le_bytes(bytes))
}

fn set_security(key: &Key) -> Result<(), MakError> {
    let sddl = wide(MAK_SECURITY_SDDL);
    let mut descriptor = null_mut();
    let mut size = 0u32;
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            &mut size,
        )
    } == 0
    {
        return Err(os(
            "ConvertStringSecurityDescriptorToSecurityDescriptorW",
            last_os_hresult(),
        ));
    }
    let descriptor = LocalAllocation(descriptor);
    let status = unsafe {
        NCryptSetProperty(
            key.0,
            NCRYPT_SECURITY_DESCR_PROPERTY,
            descriptor.0.cast::<u8>().cast_const(),
            size,
            SECURITY_INFORMATION,
        )
    };
    check("NCryptSetProperty", status)
}

fn read_descriptor(key: &Key) -> Result<Vec<u64>, MakError> {
    let mut size = 0u32;
    let status = unsafe {
        NCryptGetProperty(
            key.0,
            NCRYPT_SECURITY_DESCR_PROPERTY,
            null_mut(),
            0,
            &mut size,
            SECURITY_INFORMATION,
        )
    };
    check("NCryptGetProperty", status)?;
    if size == 0 || size > MAX_DESCRIPTOR_BYTES {
        return Err(MakError::AccessMismatch);
    }
    let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
    let mut written = 0u32;
    let status = unsafe {
        NCryptGetProperty(
            key.0,
            NCRYPT_SECURITY_DESCR_PROPERTY,
            buffer.as_mut_ptr().cast::<u8>(),
            size,
            &mut written,
            SECURITY_INFORMATION,
        )
    };
    check("NCryptGetProperty", status)?;
    if written == 0 || written > size {
        return Err(MakError::AccessMismatch);
    }
    Ok(buffer)
}

fn owner_of(pointer: *mut std::ffi::c_void) -> Result<String, MakError> {
    let mut owner: PSID = null_mut();
    let mut defaulted = 0;
    if unsafe { GetSecurityDescriptorOwner(pointer, &mut owner, &mut defaulted) } == 0
        || owner.is_null()
    {
        return Err(MakError::AccessMismatch);
    }
    sid_to_string(owner).map_err(|_| MakError::AccessMismatch)
}

fn read_ace(dacl: *mut ACL, index: u32) -> Result<MakAce, MakError> {
    let mut raw = null_mut();
    if unsafe { GetAce(dacl, index, &mut raw) } == 0 || raw.is_null() {
        return Err(MakError::AccessMismatch);
    }
    let header = unsafe { &*raw.cast::<ACE_HEADER>() };
    let inherit_only = u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0;
    if header.AceType != ACCESS_ALLOWED_ACE_TYPE {
        return Ok(MakAce {
            allow: false,
            inherit_only,
            mask: 0,
            sid: String::new(),
        });
    }
    let allowed = raw.cast::<ACCESS_ALLOWED_ACE>();
    let sid: PSID = unsafe { std::ptr::addr_of_mut!((*allowed).SidStart) }.cast();
    Ok(MakAce {
        allow: true,
        inherit_only,
        mask: unsafe { (*allowed).Mask },
        sid: sid_to_string(sid).map_err(|_| MakError::AccessMismatch)?,
    })
}

struct ReadBack {
    owner: String,
    protected: bool,
    aces: Vec<MakAce>,
}

fn read_back(key: &Key) -> Result<ReadBack, MakError> {
    let mut descriptor = read_descriptor(key)?;
    let pointer = descriptor.as_mut_ptr().cast::<std::ffi::c_void>();
    let owner = owner_of(pointer)?;
    let mut control = 0u16;
    let mut revision = 0u32;
    if unsafe { GetSecurityDescriptorControl(pointer, &mut control, &mut revision) } == 0 {
        return Err(MakError::AccessMismatch);
    }
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl: *mut ACL = null_mut();
    if unsafe { GetSecurityDescriptorDacl(pointer, &mut present, &mut dacl, &mut defaulted) } == 0
        || present == 0
        || dacl.is_null()
    {
        return Err(MakError::AccessMismatch);
    }
    let mut size = ACL_SIZE_INFORMATION::default();
    if unsafe {
        GetAclInformation(
            dacl,
            std::ptr::addr_of_mut!(size).cast(),
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        return Err(MakError::AccessMismatch);
    }
    let aces = (0..size.AceCount)
        .map(|index| read_ace(dacl, index))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ReadBack {
        owner,
        protected: control & SE_DACL_PROTECTED != 0,
        aces,
    })
}

fn export_public(key: &Key) -> Result<MakPublicPoint, MakError> {
    let mut blob = [0u8; PUBLIC_BLOB_BYTES];
    let mut written = 0u32;
    let status = unsafe {
        NCryptExportKey(
            key.0,
            0,
            BCRYPT_ECCPUBLIC_BLOB,
            null(),
            blob.as_mut_ptr(),
            blob.len() as u32,
            &mut written,
            NCRYPT_SILENT_FLAG,
        )
    };
    check("NCryptExportKey", status)?;
    let magic = u32::from_le_bytes([blob[0], blob[1], blob[2], blob[3]]);
    let length = u32::from_le_bytes([blob[4], blob[5], blob[6], blob[7]]);
    if written as usize != PUBLIC_BLOB_BYTES
        || magic != BCRYPT_ECDSA_PUBLIC_P256_MAGIC
        || length as usize != COORDINATE_BYTES
    {
        return Err(MakError::KeyMismatch);
    }
    let mut x = [0u8; COORDINATE_BYTES];
    let mut y = [0u8; COORDINATE_BYTES];
    x.copy_from_slice(&blob[ECC_HEADER_BYTES..ECC_HEADER_BYTES + COORDINATE_BYTES]);
    y.copy_from_slice(&blob[ECC_HEADER_BYTES + COORDINATE_BYTES..]);
    Ok(MakPublicPoint { x, y })
}

fn policy_holds(key: &Key, store: MakStore, property: PCWSTR, expected: u32) -> bool {
    match get_dword(key, property) {
        Ok(value) => value == expected,
        Err(_) => store == MakStore::Platform,
    }
}

fn verify_created(key: &Key, store: MakStore) -> Result<MakPublicPoint, MakError> {
    let read = read_back(key)?;
    if !owner_is_expected(&read.owner)
        || !dacl_is_expected(read.protected, &read.aces)
        || !policy_holds(key, store, NCRYPT_EXPORT_POLICY_PROPERTY, 0)
        || !policy_holds(
            key,
            store,
            NCRYPT_KEY_USAGE_PROPERTY,
            NCRYPT_ALLOW_SIGNING_FLAG,
        )
    {
        return Err(MakError::AccessMismatch);
    }
    export_public(key)
}

fn create_in(store: MakStore, name: &[u16]) -> Result<MakPublicPoint, MakError> {
    let provider = open_provider(store)?;
    let mut handle: NCRYPT_KEY_HANDLE = 0;
    let status = unsafe {
        NCryptCreatePersistedKey(
            provider.0,
            &mut handle,
            BCRYPT_ECDSA_P256_ALGORITHM,
            name.as_ptr(),
            0,
            NCRYPT_MACHINE_KEY_FLAG,
        )
    };
    if status == NTE_EXISTS {
        return Err(MakError::Exists);
    }
    check("NCryptCreatePersistedKey", status)?;
    let key = Key(handle);
    set_dword(&key, NCRYPT_EXPORT_POLICY_PROPERTY, 0)?;
    set_dword(&key, NCRYPT_KEY_USAGE_PROPERTY, NCRYPT_ALLOW_SIGNING_FLAG)?;
    set_security(&key)?;
    check("NCryptFinalizeKey", unsafe {
        NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG)
    })?;
    match verify_created(&key, store) {
        Ok(public) => Ok(public),
        Err(error) => {
            if key.delete(store).is_err() {
                return Err(MakError::AccessMismatch);
            }
            Err(error)
        }
    }
}

pub(super) fn create(name: &str, require_tpm: bool) -> Result<CreatedMak, MakError> {
    let name = wide(name);
    let platform_failure = match create_in(MakStore::Platform, &name) {
        Ok(public) => {
            return Ok(CreatedMak {
                store: MakStore::Platform,
                public,
                platform_failure: None,
            });
        }
        Err(error @ (MakError::Exists | MakError::AccessMismatch)) => return Err(error),
        Err(_) if require_tpm => return Err(MakError::TpmUnavailable),
        Err(error) => error,
    };
    create_in(MakStore::Software, &name).map(|public| CreatedMak {
        store: MakStore::Software,
        public,
        platform_failure: Some(platform_failure),
    })
}

pub(super) fn public(name: &str, store: MakStore) -> Result<MakPublicPoint, MakError> {
    export_public(&open_key(store, &wide(name))?)
}

pub(super) fn sign(
    name: &str,
    store: MakStore,
    accept: &dyn Fn(&MakPublicPoint) -> bool,
    digest: &[u8; 32],
) -> Result<[u8; SIGNATURE_BYTES], MakError> {
    let key = open_key(store, &wide(name))?;
    if !accept(&export_public(&key)?) {
        return Err(MakError::KeyMismatch);
    }
    let mut signature = [0u8; SIGNATURE_BYTES];
    let mut written = 0u32;
    let status = unsafe {
        NCryptSignHash(
            key.0,
            null(),
            digest.as_ptr(),
            digest.len() as u32,
            signature.as_mut_ptr(),
            signature.len() as u32,
            &mut written,
            NCRYPT_SILENT_FLAG,
        )
    };
    check("NCryptSignHash", status)?;
    if written as usize != SIGNATURE_BYTES {
        return Err(MakError::KeyMismatch);
    }
    Ok(signature)
}

pub(super) fn delete(name: &str, store: MakStore) -> Result<bool, MakError> {
    match open_key(store, &wide(name)) {
        Ok(key) => key.delete(store).map(|()| true),
        Err(MakError::NotFound) => Ok(false),
        Err(error) => Err(error),
    }
}

pub(super) fn os_principal() -> Result<String> {
    current_user_sid()
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Security::Cryptography::BCRYPT_ECCPRIVATE_BLOB;

    #[test]
    fn win32_errors_are_reported_as_hresults() {
        assert_eq!(
            hresult_from_win32(5),
            i32::from_ne_bytes(0x8007_0005u32.to_ne_bytes())
        );
        assert_eq!(
            hresult_from_win32(1337),
            i32::from_ne_bytes(0x8007_0539u32.to_ne_bytes())
        );
        assert_eq!(hresult_from_win32(0), 0);
        assert_eq!(hresult_from_win32(-1), -1);
    }

    #[test]
    fn the_platform_provider_deletes_without_the_silent_flag_it_rejects() {
        assert_eq!(delete_flags(MakStore::Platform), 0);
        assert_eq!(delete_flags(MakStore::Software), NCRYPT_SILENT_FLAG);
    }

    fn test_key_name() -> String {
        let mut random = [0u8; 4];
        getrandom::getrandom(&mut random).expect("random");
        format!("Ellmgate-MAK-7e57000000000000-{}", hex::encode(random))
    }

    struct DeleteOnDrop(String);

    impl Drop for DeleteOnDrop {
        fn drop(&mut self) {
            let _ = delete(&self.0, MakStore::Software);
        }
    }

    #[test]
    #[ignore = "creates and deletes a real software-KSP machine key; run on an elevated Windows CI runner"]
    fn mak_cng_software_machine_key_is_sign_only_and_not_exportable() {
        let name = test_key_name();
        let _cleanup = DeleteOnDrop(name.clone());
        let wide_name = wide(&name);
        let public = create_in(MakStore::Software, &wide_name).expect("create");
        let key = open_key(MakStore::Software, &wide_name).expect("open");
        let read = read_back(&key).expect("descriptor");
        assert!(owner_is_expected(&read.owner), "{}", read.owner);
        assert_eq!(read.owner, "S-1-5-32-544");
        assert!(
            dacl_is_expected(read.protected, &read.aces),
            "{:?}",
            read.aces
        );
        assert_eq!(
            get_dword(&key, NCRYPT_EXPORT_POLICY_PROPERTY).expect("export policy"),
            0
        );
        let mut blob = vec![0u8; 256];
        let mut written = 0u32;
        let exported = unsafe {
            NCryptExportKey(
                key.0,
                0,
                BCRYPT_ECCPRIVATE_BLOB,
                null(),
                blob.as_mut_ptr(),
                blob.len() as u32,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        };
        assert_ne!(exported, 0, "the private key must not be exportable");
        drop(key);
        let expected = |point: &MakPublicPoint| *point == public;
        let signature = sign(&name, MakStore::Software, &expected, &[7u8; 32]).expect("sign");
        assert_eq!(signature.len(), SIGNATURE_BYTES);
        let refuse = |_: &MakPublicPoint| false;
        assert_eq!(
            sign(&name, MakStore::Software, &refuse, &[7u8; 32]).err(),
            Some(MakError::KeyMismatch)
        );
        assert_eq!(
            create_in(MakStore::Software, &wide_name).err(),
            Some(MakError::Exists)
        );
        assert_eq!(delete(&name, MakStore::Software), Ok(true));
        assert_eq!(delete(&name, MakStore::Software), Ok(false));
        assert_eq!(
            public_key_absent(&name),
            Some(MakError::NotFound),
            "the key is gone"
        );
    }

    fn public_key_absent(name: &str) -> Option<MakError> {
        public(name, MakStore::Software).err()
    }
}
