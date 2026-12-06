use std::collections::BTreeSet;
use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, BOOL, HANDLE, HLOCAL, WAIT_ABANDONED, WAIT_OBJECT_0,
};
use windows::Win32::NetworkManagement::WindowsFirewall::{
    NetworkIsolationGetAppContainerConfig, NetworkIsolationSetAppContainerConfig,
};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::Isolation::GetAppContainerFolderPath;
use windows::Win32::Security::{
    CopySid, GetLengthSid, PSID, SECURITY_ATTRIBUTES, SID_AND_ATTRIBUTES,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Memory::{GetProcessHeap, HeapFree, HEAP_FLAGS};
use windows::Win32::System::Threading::{CreateMutexExW, ReleaseMutex, WaitForSingleObject};

use crate::loopback_gc::{
    ensure_no_spawns_in_flight, gc_report, merged_for_add, parse_owned, plan_owned_gc,
    remaining_owned, render_owned,
};
use crate::win_security::LocalSecurityDescriptor;

const ERROR_SUCCESS: u32 = 0;
const SPAWN_LOCK_TIMEOUT_MS: u32 = 30_000;
const GC_LOCK_TIMEOUT_MS: u32 = 5_000;
const MUTEX_SDDL: &str = "D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x00100001;;;AU)";
const MUTEX_SYNCHRONIZE_AND_MODIFY: u32 = 0x0010_0001;
const OWNERSHIP_DIR: [&str; 2] = ["Ellmgate", "sandbox"];
const OWNERSHIP_FILE: &str = "loopback-exemptions.txt";

struct ExemptionLock(HANDLE);

impl ExemptionLock {
    fn acquire(timeout_ms: u32) -> Result<Self> {
        let descriptor = LocalSecurityDescriptor::from_sddl(MUTEX_SDDL)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.raw().0,
            bInheritHandle: BOOL(0),
        };
        let handle = unsafe {
            CreateMutexExW(
                Some(&attributes),
                w!("Global\\EllmgateSandboxLoopbackExemptions"),
                0,
                MUTEX_SYNCHRONIZE_AND_MODIFY,
            )
        }
        .context("CreateMutexExW(loopback exemption lock) failed")?;
        let waited = unsafe { WaitForSingleObject(handle, timeout_ms) };
        if waited == WAIT_OBJECT_0 || waited == WAIT_ABANDONED {
            return Ok(Self(handle));
        }
        unsafe {
            let _ = CloseHandle(handle);
        }
        bail!("timed out waiting for the loopback exemption lock")
    }
}

impl Drop for ExemptionLock {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

fn copy_sid(sid: PSID) -> Option<Vec<u8>> {
    if sid.0.is_null() {
        return None;
    }
    let len = unsafe { GetLengthSid(sid) };
    if len == 0 {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    let copied = unsafe { CopySid(len, PSID(buf.as_mut_ptr() as *mut _), sid) };
    copied.is_ok().then_some(buf)
}

fn read_exemptions() -> Result<Vec<Vec<u8>>> {
    let mut count: u32 = 0;
    let mut arr: *mut SID_AND_ATTRIBUTES = std::ptr::null_mut();
    let rc = unsafe { NetworkIsolationGetAppContainerConfig(&mut count, &mut arr) };
    if rc != ERROR_SUCCESS {
        bail!("NetworkIsolationGetAppContainerConfig failed (code redacted)");
    }
    let mut owned: Vec<Vec<u8>> = Vec::with_capacity(count as usize);
    if !arr.is_null() && count > 0 {
        let slice = unsafe { std::slice::from_raw_parts(arr, count as usize) };
        owned.extend(slice.iter().filter_map(|entry| copy_sid(entry.Sid)));
    }
    free_get_array(arr, count);
    Ok(owned)
}

fn free_get_array(arr: *mut SID_AND_ATTRIBUTES, count: u32) {
    if arr.is_null() {
        return;
    }
    unsafe {
        let heap = match GetProcessHeap() {
            Ok(h) => h,
            Err(_) => return,
        };
        if count > 0 {
            let slice = std::slice::from_raw_parts(arr, count as usize);
            for entry in slice {
                if !entry.Sid.0.is_null() {
                    let _ = HeapFree(heap, HEAP_FLAGS(0), Some(entry.Sid.0 as *const _));
                }
            }
        }
        let _ = HeapFree(heap, HEAP_FLAGS(0), Some(arr as *const _));
    }
}

fn write_exemptions(sids: &[Vec<u8>]) -> Result<()> {
    let entries: Vec<SID_AND_ATTRIBUTES> = sids
        .iter()
        .map(|buf| SID_AND_ATTRIBUTES {
            Sid: PSID(buf.as_ptr() as *mut _),
            Attributes: 0,
        })
        .collect();
    let rc = unsafe { NetworkIsolationSetAppContainerConfig(&entries) };
    if rc != ERROR_SUCCESS {
        bail!("NetworkIsolationSetAppContainerConfig failed (code redacted)");
    }
    Ok(())
}

fn sid_string(sid_bytes: &[u8]) -> Option<String> {
    let sid = PSID(sid_bytes.as_ptr() as *mut _);
    let mut string_sid: PWSTR = PWSTR::null();
    let converted = unsafe { ConvertSidToStringSidW(sid, &mut string_sid) };
    if converted.is_err() || string_sid.is_null() {
        return None;
    }
    let text = unsafe { string_sid.to_string() }.ok();
    unsafe {
        let _ = LocalFree(HLOCAL(string_sid.0 as *mut _));
    }
    text
}

fn sid_profile_is_live(sid: &str) -> bool {
    let wide: Vec<u16> = sid.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        match GetAppContainerFolderPath(PCWSTR(wide.as_ptr())) {
            Ok(path) => {
                if !path.is_null() {
                    CoTaskMemFree(Some(path.0 as *const _));
                }
                true
            }
            Err(_) => false,
        }
    }
}

fn ownership_path() -> Result<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .context("LOCALAPPDATA is not an absolute path")?;
    Ok(OWNERSHIP_DIR
        .iter()
        .fold(base, |path, part| path.join(part))
        .join(OWNERSHIP_FILE))
}

fn read_owned() -> Result<BTreeSet<String>> {
    let path = ownership_path()?;
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(parse_owned(&text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(_) => bail!("could not read the loopback exemption ownership record"),
    }
}

fn write_owned(owned: &BTreeSet<String>) -> Result<()> {
    let path = ownership_path()?;
    let parent = path
        .parent()
        .context("the ownership record has no parent directory")?;
    std::fs::create_dir_all(parent).context("could not create the ownership record directory")?;
    let staging = path.with_extension("tmp");
    std::fs::write(&staging, render_owned(owned))
        .context("could not write the ownership record")?;
    std::fs::rename(&staging, &path).context("could not replace the ownership record")
}

fn record_ownership(sid: &[u8]) -> Result<()> {
    let text = sid_string(sid).context("could not name the AppContainer SID")?;
    let mut owned = read_owned()?;
    if owned.insert(text) {
        write_owned(&owned)?;
    }
    Ok(())
}

pub fn add_exemption(sid: PSID) -> Result<()> {
    let ours = copy_sid(sid).context("cannot add a loopback exemption for an invalid SID")?;
    let _lock = ExemptionLock::acquire(SPAWN_LOCK_TIMEOUT_MS)?;
    let merged = merged_for_add(read_exemptions(), ours.clone())
        .context("refusing to change the loopback exemption list it could not read")?;
    if let Some(list) = merged {
        write_exemptions(&list).context("NetworkIsolationSetAppContainerConfig failed")?;
    }
    let _ = record_ownership(&ours);
    Ok(())
}

pub fn gc_orphaned_exemptions(spawns_in_flight: bool) -> Result<usize> {
    ensure_no_spawns_in_flight(spawns_in_flight)?;
    let owned = read_owned()?;
    if owned.is_empty() {
        return Ok(0);
    }
    let current = read_exemptions().context("failed to read loopback exemption list")?;
    let plan = plan_owned_gc(current, &owned, |sid| sid_string(sid), sid_profile_is_live);
    if plan.needs_rewrite() {
        write_exemptions(&plan.keep).context("failed to rewrite pruned exemption list")?;
    }
    let remaining = remaining_owned(&owned, sid_profile_is_live);
    if remaining != owned {
        write_owned(&remaining)?;
    }
    Ok(plan.removed)
}

pub fn gc_orphaned_exemptions_now() -> Result<usize> {
    let lock = ExemptionLock::acquire(GC_LOCK_TIMEOUT_MS).ok();
    let removed = gc_orphaned_exemptions(lock.is_none());
    drop(lock);
    removed
}

pub fn run_gc_command() -> i32 {
    let report = gc_report(&gc_orphaned_exemptions_now());
    if report.is_error {
        eprintln!("{}", report.line);
    } else {
        println!("{}", report.line);
    }
    report.exit_code
}

#[cfg(test)]
mod tests {
    #[test]
    fn gc_refuses_while_spawns_in_flight() {
        assert!(super::gc_orphaned_exemptions(true).is_err());
    }
}
