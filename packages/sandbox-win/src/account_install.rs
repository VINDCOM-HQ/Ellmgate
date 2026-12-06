use anyhow::{bail, Context, Result};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::NetworkManagement::NetManagement::{
    NetApiBufferFree, NetLocalGroupAdd, NetLocalGroupAddMembers, NetLocalGroupDel, NetUserAdd,
    NetUserDel, NetUserGetInfo, NetUserSetInfo, LOCALGROUP_INFO_1, LOCALGROUP_MEMBERS_INFO_3,
    UF_DONT_EXPIRE_PASSWD, UF_PASSWD_CANT_CHANGE, UF_SCRIPT, USER_INFO_1, USER_INFO_1003,
    USER_PRIV_USER,
};
use windows::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmFilterAdd0, FwpmFilterDeleteByKey0, FWPM_ACTION0, FWPM_ACTION0_0,
    FWPM_CONDITION_ALE_USER_ID, FWPM_FILTER0, FWPM_FILTER_CONDITION0, FWPM_FILTER_FLAG_PERSISTENT,
    FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWP_ACTION_BLOCK,
    FWP_BYTE_BLOB, FWP_CONDITION_VALUE0_0, FWP_EMPTY, FWP_MATCH_EQUAL,
    FWP_SECURITY_DESCRIPTOR_TYPE, FWP_VALUE0, FWP_VALUE0_0,
};
use windows::Win32::Security::{
    LookupAccountNameW, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSID,
    SID_NAME_USE,
};
use windows::Win32::System::Registry::{KEY_SET_VALUE, REG_BINARY, REG_DWORD};

use crate::dpapi::protect_for_machine;
use crate::maintenance::Maintenance;
use crate::registry::{delete_machine_tree, MachineKey};
use crate::sandbox_account::{
    credential_key_sddl, offline_filter_key, password_from, AccountKind, AccountStatus,
    ACCOUNTS_KEY_PATH, ACCOUNT_COMMENT, EXIT_NOT_INSTALLED, GROUP_COMMENT, GROUP_NAME,
    INSTALLED_VALUE, LOGON_LIST_KEY_PATH, OFFLINE_FILTER_LAYERS, PASSWORD_LENGTH,
};
use crate::sid_bytes::sid_length;
use crate::wfp::{check, open_engine, sublayer_key, wide};
use crate::win_security::{fill_random, sid_to_string, LocalSecurityDescriptor};

const EXIT_OK: i32 = 0;
const EXIT_FAILED: i32 = 3;
const NERR_SUCCESS: u32 = 0;
const NERR_GROUP_EXISTS: u32 = 2223;
const NERR_USER_EXISTS: u32 = 2224;
const NERR_GROUP_NOT_FOUND: u32 = 2220;
const NERR_USER_NOT_FOUND: u32 = 2221;
const ERROR_ALIAS_EXISTS: u32 = 1379;
const ERROR_NO_SUCH_ALIAS: u32 = 1376;
const ERROR_MEMBER_IN_ALIAS: u32 = 1378;
const FWP_ACTRL_MATCH_FILTER: &str = "CC";
const FILTER_NAME: &str = "Ellmgate sandbox offline account";
const ELEVATION_HINT: &str = "Run it from an elevated prompt as an administrator (or as SYSTEM through Intune or Configuration Manager).";

pub fn run(command: &Maintenance) -> Option<i32> {
    match command {
        Maintenance::InstallAccount => Some(report(install(), "install-account", "installed")),
        Maintenance::UninstallAccount => Some(report(uninstall(), "uninstall-account", "removed")),
        Maintenance::AccountStatus => Some(status()),
        _ => None,
    }
}

fn report(outcome: Result<()>, verb: &str, done: &str) -> i32 {
    match outcome {
        Ok(()) => {
            println!("ellmgate-sandbox: sandbox accounts {done}");
            EXIT_OK
        }
        Err(error) => {
            eprintln!("ellmgate-sandbox: {verb} failed: {error:#}. {ELEVATION_HINT}");
            EXIT_FAILED
        }
    }
}

fn status() -> i32 {
    let report = AccountStatus {
        marker: installed_marker(),
        offline_user: user_exists(AccountKind::Offline),
        online_user: user_exists(AccountKind::Online),
        credentials_readable: AccountKind::ALL
            .iter()
            .all(|kind| crate::account_launch::read_password(*kind).is_ok()),
    };
    println!("{}", report.report());
    if report.ready() {
        EXIT_OK
    } else {
        EXIT_NOT_INSTALLED
    }
}

pub fn installed_marker() -> bool {
    crate::account_launch::read_installed_marker() == Some(1)
}

fn win32(rc: windows::Win32::Foundation::WIN32_ERROR, call: &str) -> Result<()> {
    if rc != ERROR_SUCCESS {
        bail!("{call} failed: {:#x}", rc.0);
    }
    Ok(())
}

fn net(rc: u32, call: &str, tolerated: &[u32]) -> Result<()> {
    if rc == NERR_SUCCESS || tolerated.contains(&rc) {
        return Ok(());
    }
    bail!("{call} failed: {rc}")
}

fn random_password() -> Result<String> {
    let mut random = [0u8; PASSWORD_LENGTH * 2];
    fill_random(&mut random)?;
    Ok(password_from(&random))
}

fn ensure_group() -> Result<()> {
    let mut name = wide(GROUP_NAME);
    let mut comment = wide(GROUP_COMMENT);
    let info = LOCALGROUP_INFO_1 {
        lgrpi1_name: PWSTR(name.as_mut_ptr()),
        lgrpi1_comment: PWSTR(comment.as_mut_ptr()),
    };
    let rc = unsafe { NetLocalGroupAdd(PCWSTR::null(), 1, std::ptr::from_ref(&info).cast(), None) };
    net(
        rc,
        "NetLocalGroupAdd",
        &[NERR_GROUP_EXISTS, ERROR_ALIAS_EXISTS],
    )
}

fn ensure_user(kind: AccountKind, password: &str) -> Result<()> {
    let mut name = wide(kind.user_name());
    let mut secret = wide(password);
    let mut comment = wide(ACCOUNT_COMMENT);
    let info = USER_INFO_1 {
        usri1_name: PWSTR(name.as_mut_ptr()),
        usri1_password: PWSTR(secret.as_mut_ptr()),
        usri1_password_age: 0,
        usri1_priv: USER_PRIV_USER,
        usri1_home_dir: PWSTR::null(),
        usri1_comment: PWSTR(comment.as_mut_ptr()),
        usri1_flags: UF_SCRIPT | UF_DONT_EXPIRE_PASSWD | UF_PASSWD_CANT_CHANGE,
        usri1_script_path: PWSTR::null(),
    };
    let rc = unsafe { NetUserAdd(PCWSTR::null(), 1, std::ptr::from_ref(&info).cast(), None) };
    let outcome = if rc == NERR_USER_EXISTS {
        let reset = USER_INFO_1003 {
            usri1003_password: PWSTR(secret.as_mut_ptr()),
        };
        let rc = unsafe {
            NetUserSetInfo(
                PCWSTR::null(),
                &HSTRING::from(kind.user_name()),
                1003,
                std::ptr::from_ref(&reset).cast(),
                None,
            )
        };
        net(rc, "NetUserSetInfo", &[])
    } else {
        net(rc, "NetUserAdd", &[])
    };
    secret.iter_mut().for_each(|unit| *unit = 0);
    outcome
}

fn add_to_group(kind: AccountKind) -> Result<()> {
    let mut qualified = wide(&format!(".\\{}", kind.user_name()));
    let member = LOCALGROUP_MEMBERS_INFO_3 {
        lgrmi3_domainandname: PWSTR(qualified.as_mut_ptr()),
    };
    let rc = unsafe {
        NetLocalGroupAddMembers(
            PCWSTR::null(),
            &HSTRING::from(GROUP_NAME),
            3,
            std::ptr::from_ref(&member).cast(),
            1,
        )
    };
    net(rc, "NetLocalGroupAddMembers", &[ERROR_MEMBER_IN_ALIAS])
}

pub fn user_exists(kind: AccountKind) -> bool {
    let mut buffer: *mut u8 = std::ptr::null_mut();
    let rc = unsafe {
        let rc = NetUserGetInfo(
            PCWSTR::null(),
            &HSTRING::from(kind.user_name()),
            0,
            &mut buffer,
        );
        if !buffer.is_null() {
            let _ = NetApiBufferFree(Some(buffer.cast()));
        }
        rc
    };
    rc == NERR_SUCCESS
}

struct AccountLookup {
    outcome: windows::core::Result<()>,
    sid_size: u32,
    domain_size: u32,
}

fn capacity(length: usize) -> u32 {
    u32::try_from(length).unwrap_or(u32::MAX)
}

fn lookup_account_name(name: &HSTRING, sid: &mut [u8], domain: &mut [u16]) -> AccountLookup {
    let mut sid_size = capacity(sid.len());
    let mut domain_size = capacity(domain.len());
    let sid_out = if sid.is_empty() {
        PSID::default()
    } else {
        PSID(sid.as_mut_ptr().cast())
    };
    let domain_out = if domain.is_empty() {
        PWSTR::null()
    } else {
        PWSTR(domain.as_mut_ptr())
    };
    let mut usage = SID_NAME_USE::default();
    let outcome = unsafe {
        LookupAccountNameW(
            PCWSTR::null(),
            name,
            sid_out,
            &mut sid_size,
            domain_out,
            &mut domain_size,
            &mut usage,
        )
    };
    AccountLookup {
        outcome,
        sid_size,
        domain_size,
    }
}

pub fn account_sid(name: &str) -> Result<Vec<u8>> {
    let name = HSTRING::from(name);
    let probe = lookup_account_name(&name, &mut [], &mut []);
    if probe.sid_size == 0 {
        bail!("LookupAccountNameW could not find a sandbox account");
    }
    let mut sid = vec![0u8; probe.sid_size as usize];
    let mut domain = vec![0u16; probe.domain_size.max(1) as usize];
    lookup_account_name(&name, &mut sid, &mut domain)
        .outcome
        .context("LookupAccountNameW failed")?;
    if sid_length(&sid).is_none() {
        bail!("LookupAccountNameW returned a malformed SID");
    }
    Ok(sid)
}

fn hide_from_sign_in(kind: AccountKind) -> Result<()> {
    let key = MachineKey::create(LOGON_LIST_KEY_PATH)?;
    let hidden = 0u32.to_le_bytes();
    let rc = key.set_value(kind.user_name(), REG_DWORD, &hidden);
    win32(rc, "RegSetValueExW (sign-in list)")
}

fn protect(password: &str) -> Result<Vec<u8>> {
    let mut plain: Vec<u8> = password.as_bytes().to_vec();
    let protected = protect_for_machine(&plain, "Ellmgate sandbox account");
    plain.iter_mut().for_each(|byte| *byte = 0);
    protected
}

fn credentials_key(group_sid: &str) -> Result<MachineKey> {
    let key = MachineKey::create(ACCOUNTS_KEY_PATH)?;
    let descriptor = LocalSecurityDescriptor::from_sddl(&credential_key_sddl(group_sid))?;
    let rc = key.set_security(
        DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
        &descriptor,
    );
    win32(rc, "RegSetKeySecurity (sandbox accounts)")?;
    Ok(key)
}

fn set_value(
    key: &MachineKey,
    name: &str,
    kind: windows::Win32::System::Registry::REG_VALUE_TYPE,
    data: &[u8],
) -> Result<()> {
    win32(
        key.set_value(name, kind, data),
        "RegSetValueExW (sandbox accounts)",
    )
}

const OFFLINE_LAYERS: [windows::core::GUID; OFFLINE_FILTER_LAYERS as usize] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
];

fn remove_offline_filters(engine: windows::Win32::Foundation::HANDLE) {
    for index in 0..OFFLINE_LAYERS.len() {
        let key = windows::core::GUID::from_u128(offline_filter_key(index as u8));
        unsafe {
            let _ = FwpmFilterDeleteByKey0(engine, &key);
        }
    }
}

fn install_offline_filters(offline_sid: &str) -> Result<()> {
    let engine = open_engine(false).context("opening the filter engine")?;
    let handle = engine.handle();
    remove_offline_filters(handle);
    let descriptor = LocalSecurityDescriptor::from_sddl(&format!(
        "O:SYG:SYD:(A;;{FWP_ACTRL_MATCH_FILTER};;;{offline_sid})"
    ))?;
    let mut blob = FWP_BYTE_BLOB {
        size: descriptor.length(),
        data: descriptor.raw().0.cast(),
    };
    for (index, layer) in OFFLINE_LAYERS.iter().enumerate() {
        let mut condition = FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_ALE_USER_ID,
            matchType: FWP_MATCH_EQUAL,
            ..Default::default()
        };
        condition.conditionValue.r#type = FWP_SECURITY_DESCRIPTOR_TYPE;
        condition.conditionValue.Anonymous = FWP_CONDITION_VALUE0_0 {
            sd: std::ptr::from_mut(&mut blob),
        };
        let mut name = wide(FILTER_NAME);
        let mut filter = FWPM_FILTER0 {
            filterKey: windows::core::GUID::from_u128(offline_filter_key(index as u8)),
            layerKey: *layer,
            subLayerKey: sublayer_key(),
            flags: FWPM_FILTER_FLAG_PERSISTENT,
            weight: FWP_VALUE0 {
                r#type: FWP_EMPTY,
                Anonymous: FWP_VALUE0_0::default(),
            },
            numFilterConditions: 1,
            filterCondition: std::ptr::from_mut(&mut condition),
            action: FWPM_ACTION0 {
                r#type: FWP_ACTION_BLOCK,
                Anonymous: FWPM_ACTION0_0::default(),
            },
            ..Default::default()
        };
        filter.displayData.name = PWSTR(name.as_mut_ptr());
        let rc = unsafe { FwpmFilterAdd0(handle, &filter, None, None) };
        check(rc, "FwpmFilterAdd0 (offline account)")?;
    }
    Ok(())
}

fn install() -> Result<()> {
    crate::firewall_install::install_component()
        .context("installing the firewall component the offline account's filters live in")?;
    ensure_group().context("creating the sandbox group")?;
    let group = sid_to_string(&account_sid(GROUP_NAME)?)?;
    let key = credentials_key(&group).context("protecting the sandbox credentials")?;
    set_value(&key, INSTALLED_VALUE, REG_DWORD, &0u32.to_le_bytes())?;
    for kind in AccountKind::ALL {
        let password = random_password()?;
        ensure_user(kind, &password).context("creating a sandbox account")?;
        let blob = protect(&password).context("protecting a sandbox password")?;
        drop(password);
        set_value(&key, kind.credential_value(), REG_BINARY, &blob)?;
        add_to_group(kind).context("adding a sandbox account to its group")?;
        hide_from_sign_in(kind).context("hiding a sandbox account from the sign-in screen")?;
    }
    for kind in AccountKind::ALL.iter().filter(|kind| kind.blocks_network()) {
        let sid = sid_to_string(&account_sid(kind.user_name())?)?;
        install_offline_filters(&sid).context("blocking the offline account's network")?;
    }
    set_value(&key, INSTALLED_VALUE, REG_DWORD, &1u32.to_le_bytes())
}

fn delete_sign_in_entries() {
    let Some(key) = MachineKey::open(LOGON_LIST_KEY_PATH, KEY_SET_VALUE) else {
        return;
    };
    for kind in AccountKind::ALL {
        let _ = key.delete_value(kind.user_name());
    }
}

fn uninstall() -> Result<()> {
    if let Ok(engine) = open_engine(false) {
        remove_offline_filters(engine.handle());
    }
    for kind in AccountKind::ALL {
        let rc = unsafe { NetUserDel(PCWSTR::null(), &HSTRING::from(kind.user_name())) };
        net(rc, "NetUserDel", &[NERR_USER_NOT_FOUND])?;
    }
    let rc = unsafe { NetLocalGroupDel(PCWSTR::null(), &HSTRING::from(GROUP_NAME)) };
    net(
        rc,
        "NetLocalGroupDel",
        &[NERR_GROUP_NOT_FOUND, ERROR_NO_SUCH_ALIAS],
    )?;
    delete_sign_in_entries();
    let rc = delete_machine_tree(ACCOUNTS_KEY_PATH);
    if rc != ERROR_SUCCESS && rc != ERROR_FILE_NOT_FOUND {
        win32(rc, "RegDeleteTreeW (sandbox accounts)")?;
    }
    Ok(())
}
