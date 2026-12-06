use anyhow::{bail, Context, Result};
use windows::core::{GUID, PWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Foundation::{
    FWP_E_ALREADY_EXISTS, FWP_E_IN_USE, FWP_E_PROVIDER_NOT_FOUND, FWP_E_SUBLAYER_NOT_FOUND,
};
use windows::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmFilterGetSecurityInfoByKey0, FwpmFilterSetSecurityInfoByKey0,
    FwpmLayerGetSecurityInfoByKey0, FwpmLayerSetSecurityInfoByKey0, FwpmProviderAdd0,
    FwpmProviderDeleteByKey0, FwpmProviderSetSecurityInfoByKey0, FwpmSubLayerAdd0,
    FwpmSubLayerDeleteByKey0, FwpmSubLayerSetSecurityInfoByKey0, FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWPM_PROVIDER0, FWPM_PROVIDER_FLAG_PERSISTENT, FWPM_SUBLAYER0,
    FWPM_SUBLAYER_FLAG_PERSISTENT,
};
use windows::Win32::Security::Authorization::{
    SetEntriesInAclW, ACCESS_MODE, EXPLICIT_ACCESS_W, GRANT_ACCESS, NO_MULTIPLE_TRUSTEE,
    REVOKE_ACCESS, TRUSTEE_IS_SID, TRUSTEE_IS_WELL_KNOWN_GROUP, TRUSTEE_W,
};
use windows::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, NO_INHERITANCE, PROTECTED_DACL_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR,
};

use crate::firewall_marker::{
    previous_grants, status_report, FirewallMarker, GrantRecord, EXIT_NOT_INSTALLED,
};
use crate::firewall_policy::{
    grant_recorded, plan_grant, provider_sddl, sublayer_sddl, GrantPlan,
    FILTER_CONTAINER_USER_RIGHTS, LAYER_USER_RIGHTS, RUNTIME_PRINCIPAL_SID, SUBLAYER_WEIGHT,
};
use crate::maintenance::Maintenance;
use crate::marker_store;
use crate::wfp::{self, check, open_engine, provider_key, release, sublayer_key, wide};
use crate::win_security::{dacl_sddl, LocalAcl, LocalSecurityDescriptor, LocalSid};

const EXIT_OK: i32 = 0;
const EXIT_FAILED: i32 = 3;
const PROVIDER_NAME: &str = "Ellmgate";
const SUBLAYER_NAME: &str = "Ellmgate sandbox loopback narrowing";
const ELEVATION_HINT: &str = "Run it from an elevated prompt as an administrator (or as SYSTEM through Intune or Configuration Manager).";

#[derive(Copy, Clone)]
enum SecuredObject {
    FilterContainer,
    Layer(GUID),
}

pub fn install_component() -> Result<()> {
    install()
}

pub fn run(command: &Maintenance) -> i32 {
    match command {
        Maintenance::InstallFirewall => report(install(), "install-firewall", "installed"),
        Maintenance::UninstallFirewall => report(uninstall(), "uninstall-firewall", "removed"),
        Maintenance::FirewallStatus => status(),
        Maintenance::GcLoopback => crate::loopback::run_gc_command(),
        _ => EXIT_FAILED,
    }
}

fn report(outcome: Result<()>, verb: &str, done: &str) -> i32 {
    match outcome {
        Ok(()) => {
            println!("ellmgate-sandbox: firewall component {done}");
            EXIT_OK
        }
        Err(error) => {
            eprintln!("ellmgate-sandbox: {verb} failed: {error:#}. {ELEVATION_HINT}");
            EXIT_FAILED
        }
    }
}

fn status() -> i32 {
    let marker = marker_store::read_marker().ok().flatten();
    let (provider, sublayer) = match open_engine(false) {
        Ok(engine) => (
            wfp::provider_present(engine.handle()),
            wfp::sublayer_present(engine.handle()),
        ),
        Err(_) => (false, false),
    };
    let report = status_report(marker, provider, sublayer);
    report.lines.iter().for_each(|line| println!("{line}"));
    if report.exit_code == EXIT_OK {
        EXIT_OK
    } else {
        EXIT_NOT_INSTALLED
    }
}

fn install() -> Result<()> {
    let engine = open_engine(false).context("opening the filter engine")?;
    let handle = engine.handle();
    add_provider(handle).context("adding the provider")?;
    add_sublayer(handle).context("adding the sublayer")?;
    let previous = previous_grants(marker_store::read_marker().ok().flatten());
    let grants = GrantRecord {
        filter_container: ensure_grant(
            handle,
            SecuredObject::FilterContainer,
            FILTER_CONTAINER_USER_RIGHTS,
            previous.filter_container,
        )
        .context("granting filter add rights")?,
        layer_v4: ensure_grant(
            handle,
            SecuredObject::Layer(FWPM_LAYER_ALE_AUTH_CONNECT_V4),
            LAYER_USER_RIGHTS,
            previous.layer_v4,
        )
        .context("granting IPv4 connect layer link rights")?,
        layer_v6: ensure_grant(
            handle,
            SecuredObject::Layer(FWPM_LAYER_ALE_AUTH_CONNECT_V6),
            LAYER_USER_RIGHTS,
            previous.layer_v6,
        )
        .context("granting IPv6 connect layer link rights")?,
    };
    marker_store::write_marker(FirewallMarker::current(grants))
        .context("writing the install marker")
}

fn uninstall() -> Result<()> {
    let engine = open_engine(false).context("opening the filter engine")?;
    let handle = engine.handle();
    let sublayer = sublayer_key();
    let rc = unsafe { FwpmSubLayerDeleteByKey0(handle, &sublayer) };
    if rc == FWP_E_IN_USE.0 as u32 {
        bail!("an Ellmgate command is still running with active filters; close Ellmgate and try again");
    }
    if rc != FWP_E_SUBLAYER_NOT_FOUND.0 as u32 {
        check(rc, "FwpmSubLayerDeleteByKey0")?;
    }
    let provider = provider_key();
    let rc = unsafe { FwpmProviderDeleteByKey0(handle, &provider) };
    if rc != FWP_E_PROVIDER_NOT_FOUND.0 as u32 {
        check(rc, "FwpmProviderDeleteByKey0")?;
    }
    let recorded =
        previous_grants(marker_store::read_marker().context("reading the install marker")?);
    revoke_if(
        handle,
        recorded.filter_container,
        SecuredObject::FilterContainer,
    )?;
    revoke_if(
        handle,
        recorded.layer_v4,
        SecuredObject::Layer(FWPM_LAYER_ALE_AUTH_CONNECT_V4),
    )?;
    revoke_if(
        handle,
        recorded.layer_v6,
        SecuredObject::Layer(FWPM_LAYER_ALE_AUTH_CONNECT_V6),
    )?;
    marker_store::delete_marker().context("deleting the install marker")
}

fn tolerate_exists(rc: u32, call: &str) -> Result<bool> {
    if rc == FWP_E_ALREADY_EXISTS.0 as u32 {
        return Ok(false);
    }
    check(rc, call)?;
    Ok(true)
}

fn add_provider(engine: HANDLE) -> Result<()> {
    let descriptor = LocalSecurityDescriptor::from_sddl(&provider_sddl())?;
    let mut name = wide(PROVIDER_NAME);
    let mut provider = FWPM_PROVIDER0 {
        providerKey: provider_key(),
        flags: FWPM_PROVIDER_FLAG_PERSISTENT,
        ..Default::default()
    };
    provider.displayData.name = PWSTR(name.as_mut_ptr());
    let rc = unsafe { FwpmProviderAdd0(engine, &provider, descriptor.raw()) };
    if tolerate_exists(rc, "FwpmProviderAdd0")? {
        return Ok(());
    }
    let key = provider_key();
    let rc = unsafe {
        FwpmProviderSetSecurityInfoByKey0(
            engine,
            Some(&key),
            (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION).0,
            None,
            None,
            Some(descriptor.dacl()?),
            None,
        )
    };
    check(rc, "FwpmProviderSetSecurityInfoByKey0")
}

fn add_sublayer(engine: HANDLE) -> Result<()> {
    let descriptor = LocalSecurityDescriptor::from_sddl(&sublayer_sddl())?;
    let mut name = wide(SUBLAYER_NAME);
    let mut provider = provider_key();
    let mut sublayer = FWPM_SUBLAYER0 {
        subLayerKey: sublayer_key(),
        flags: FWPM_SUBLAYER_FLAG_PERSISTENT,
        providerKey: &mut provider,
        weight: SUBLAYER_WEIGHT,
        ..Default::default()
    };
    sublayer.displayData.name = PWSTR(name.as_mut_ptr());
    let rc = unsafe { FwpmSubLayerAdd0(engine, &sublayer, descriptor.raw()) };
    if tolerate_exists(rc, "FwpmSubLayerAdd0")? {
        return Ok(());
    }
    let key = sublayer_key();
    let rc = unsafe {
        FwpmSubLayerSetSecurityInfoByKey0(
            engine,
            Some(&key),
            (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION).0,
            None,
            None,
            Some(descriptor.dacl()?),
            None,
        )
    };
    check(rc, "FwpmSubLayerSetSecurityInfoByKey0")
}

struct CurrentSecurity {
    descriptor: PSECURITY_DESCRIPTOR,
    dacl: *mut ACL,
}

impl Drop for CurrentSecurity {
    fn drop(&mut self) {
        release(self.descriptor.0);
    }
}

fn read_security(engine: HANDLE, object: SecuredObject) -> Result<CurrentSecurity> {
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let info = DACL_SECURITY_INFORMATION.0;
    let rc = match object {
        SecuredObject::FilterContainer => unsafe {
            FwpmFilterGetSecurityInfoByKey0(
                engine,
                None,
                info,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut dacl,
                std::ptr::null_mut(),
                &mut descriptor,
            )
        },
        SecuredObject::Layer(key) => unsafe {
            FwpmLayerGetSecurityInfoByKey0(
                engine,
                Some(&key),
                info,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut dacl,
                std::ptr::null_mut(),
                &mut descriptor,
            )
        },
    };
    let current = CurrentSecurity { descriptor, dacl };
    check(rc, "Fwpm*GetSecurityInfoByKey0")?;
    if current.dacl.is_null() {
        bail!("object has no DACL");
    }
    Ok(current)
}

fn write_dacl(engine: HANDLE, object: SecuredObject, dacl: *const ACL) -> Result<()> {
    let info = DACL_SECURITY_INFORMATION.0;
    let rc = match object {
        SecuredObject::FilterContainer => unsafe {
            FwpmFilterSetSecurityInfoByKey0(engine, None, info, None, None, Some(dacl), None)
        },
        SecuredObject::Layer(key) => unsafe {
            FwpmLayerSetSecurityInfoByKey0(engine, Some(&key), info, None, None, Some(dacl), None)
        },
    };
    check(rc, "Fwpm*SetSecurityInfoByKey0")
}

fn apply_entry(
    engine: HANDLE,
    object: SecuredObject,
    current: &CurrentSecurity,
    mode: ACCESS_MODE,
    rights: u32,
) -> Result<()> {
    let principal = LocalSid::from_string(RUNTIME_PRINCIPAL_SID)?;
    let entry = EXPLICIT_ACCESS_W {
        grfAccessPermissions: rights,
        grfAccessMode: mode,
        grfInheritance: NO_INHERITANCE,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: std::ptr::null_mut(),
            MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_WELL_KNOWN_GROUP,
            ptstrName: PWSTR(principal.raw().0.cast()),
        },
    };
    let mut updated: *mut ACL = std::ptr::null_mut();
    let rc = unsafe { SetEntriesInAclW(Some(&[entry]), Some(current.dacl), &mut updated) };
    if rc != ERROR_SUCCESS {
        bail!("SetEntriesInAclW failed: {:#x}", rc.0);
    }
    let updated = LocalAcl::from_raw(updated)?;
    write_dacl(engine, object, updated.raw())
}

fn ensure_grant(
    engine: HANDLE,
    object: SecuredObject,
    rights: u32,
    previously_recorded: bool,
) -> Result<bool> {
    let current = read_security(engine, object)?;
    let plan = plan_grant(&dacl_sddl(current.descriptor)?, rights);
    if plan != GrantPlan::AlreadyGranted {
        apply_entry(engine, object, &current, GRANT_ACCESS, rights)?;
    }
    Ok(grant_recorded(previously_recorded, plan))
}

fn revoke_if(engine: HANDLE, recorded: bool, object: SecuredObject) -> Result<()> {
    if !recorded {
        return Ok(());
    }
    let current = read_security(engine, object)?;
    apply_entry(engine, object, &current, REVOKE_ACCESS, 0)
}
