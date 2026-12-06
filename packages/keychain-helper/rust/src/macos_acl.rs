use std::os::fd::RawFd;
use std::ptr::null_mut;

type Acl = *mut std::ffi::c_void;
type AclEntry = *mut std::ffi::c_void;
type AclPermset = *mut std::ffi::c_void;

const ACL_TYPE_EXTENDED: u32 = 0x0000_0100;
const ACL_FIRST_ENTRY: i32 = 0;
const ACL_NEXT_ENTRY: i32 = -1;
const ACL_EXTENDED_ALLOW: u32 = 1;
const WRITE_PERMISSIONS: [u32; 8] = [
    1 << 2,
    1 << 4,
    1 << 5,
    1 << 6,
    1 << 8,
    1 << 10,
    1 << 12,
    1 << 13,
];

unsafe extern "C" {
    fn acl_get_fd_np(fd: i32, acl_type: u32) -> Acl;
    fn acl_get_entry(acl: Acl, entry_id: i32, entry: *mut AclEntry) -> i32;
    fn acl_get_tag_type(entry: AclEntry, tag: *mut u32) -> i32;
    fn acl_get_permset(entry: AclEntry, permset: *mut AclPermset) -> i32;
    fn acl_get_perm_np(permset: AclPermset, perm: u32) -> i32;
    fn acl_free(object: *mut std::ffi::c_void) -> i32;
}

struct OwnedAcl(Acl);

impl Drop for OwnedAcl {
    fn drop(&mut self) {
        unsafe { acl_free(self.0) };
    }
}

fn unreadable() -> std::io::Error {
    std::io::Error::other("could not read an access control entry")
}

fn entry_grants_write(entry: AclEntry) -> std::io::Result<bool> {
    let mut tag = 0u32;
    if unsafe { acl_get_tag_type(entry, &mut tag) } != 0 {
        return Err(unreadable());
    }
    if tag != ACL_EXTENDED_ALLOW {
        return Ok(false);
    }
    let mut permset: AclPermset = null_mut();
    if unsafe { acl_get_permset(entry, &mut permset) } != 0 {
        return Err(unreadable());
    }
    for permission in WRITE_PERMISSIONS {
        match unsafe { acl_get_perm_np(permset, permission) } {
            0 => {}
            1 => return Ok(true),
            _ => return Err(unreadable()),
        }
    }
    Ok(false)
}

pub fn has_writable_entries(fd: RawFd) -> std::io::Result<bool> {
    let acl = unsafe { acl_get_fd_np(fd, ACL_TYPE_EXTENDED) };
    if acl.is_null() {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOENT) {
            return Ok(false);
        }
        return Err(error);
    }
    let acl = OwnedAcl(acl);
    let mut entry: AclEntry = null_mut();
    let mut entry_id = ACL_FIRST_ENTRY;
    while unsafe { acl_get_entry(acl.0, entry_id, &mut entry) } == 0 {
        entry_id = ACL_NEXT_ENTRY;
        if entry_grants_write(entry)? {
            return Ok(true);
        }
    }
    Ok(false)
}
