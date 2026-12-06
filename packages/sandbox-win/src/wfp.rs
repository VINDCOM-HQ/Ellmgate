use anyhow::{bail, Result};
use windows::core::{GUID, PWSTR};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFreeMemory0, FwpmProviderGetByKey0,
    FwpmSubLayerGetByKey0, FWPM_ACTION0, FWPM_ACTION0_0, FWPM_CONDITION_ALE_PACKAGE_ID,
    FWPM_CONDITION_IP_REMOTE_ADDRESS, FWPM_CONDITION_IP_REMOTE_PORT, FWPM_FILTER0,
    FWPM_FILTER_CONDITION0, FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_PROVIDER0, FWPM_SESSION0, FWPM_SESSION_FLAG_DYNAMIC, FWPM_SUBLAYER0, FWP_ACTION_BLOCK,
    FWP_ACTION_PERMIT, FWP_ACTION_TYPE, FWP_CONDITION_VALUE0_0, FWP_MATCH_EQUAL, FWP_SID,
    FWP_UINT16, FWP_UINT32, FWP_UINT8, FWP_VALUE0, FWP_VALUE0_0,
};
use windows::Win32::Security::{PSID, SID};

use crate::firewall_marker::{narrowing_readiness, NarrowingReadiness};
use crate::firewall_policy::{PROVIDER_KEY, SUBLAYER_KEY};
use crate::loopback_scope::{proxy_only_filters, FilterAction, FilterSpec, IpLayer};
use crate::marker_store;

const RPC_C_AUTHN_WINNT: u32 = 10;
const LOOPBACK_V4: u32 = 0x7f00_0001;
const FILTER_DISPLAY_NAME: &str = "Ellmgate sandbox loopback narrowing";

pub struct WfpGuard {
    engine: HANDLE,
}

impl WfpGuard {
    pub fn handle(&self) -> HANDLE {
        self.engine
    }
}

impl Drop for WfpGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = FwpmEngineClose0(self.engine);
        }
    }
}

pub enum NarrowingError {
    NotInstalled,
    Failed,
}

pub fn sublayer_key() -> GUID {
    GUID::from_u128(SUBLAYER_KEY)
}

pub fn provider_key() -> GUID {
    GUID::from_u128(PROVIDER_KEY)
}

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn check(rc: u32, call: &str) -> Result<()> {
    if rc != 0 {
        bail!("{call} failed: {rc:#x}");
    }
    Ok(())
}

pub fn open_engine(dynamic: bool) -> Result<WfpGuard> {
    let session = FWPM_SESSION0 {
        flags: if dynamic {
            FWPM_SESSION_FLAG_DYNAMIC
        } else {
            0
        },
        ..Default::default()
    };
    let mut engine = HANDLE::default();
    let rc = unsafe { FwpmEngineOpen0(None, RPC_C_AUTHN_WINNT, None, Some(&session), &mut engine) };
    check(rc, "FwpmEngineOpen0")?;
    Ok(WfpGuard { engine })
}

pub fn sublayer_present(engine: HANDLE) -> bool {
    let key = sublayer_key();
    let mut found: *mut FWPM_SUBLAYER0 = std::ptr::null_mut();
    let rc = unsafe { FwpmSubLayerGetByKey0(engine, &key, &mut found) };
    release(found.cast());
    rc == 0
}

pub fn provider_present(engine: HANDLE) -> bool {
    let key = provider_key();
    let mut found: *mut FWPM_PROVIDER0 = std::ptr::null_mut();
    let rc = unsafe { FwpmProviderGetByKey0(engine, &key, &mut found) };
    release(found.cast());
    rc == 0
}

pub fn release(pointer: *mut core::ffi::c_void) {
    if pointer.is_null() {
        return;
    }
    let mut slot = pointer;
    unsafe { FwpmFreeMemory0(&mut slot) };
}

pub fn restrict_loopback_to_proxy(
    sid: PSID,
    http_port: u16,
    socks_port: u16,
) -> Result<WfpGuard, NarrowingError> {
    if sid.0.is_null() {
        return Err(NarrowingError::Failed);
    }
    let specs = proxy_only_filters(http_port, socks_port).map_err(|_| NarrowingError::Failed)?;
    let marker = marker_store::read_marker().ok().flatten();
    let guard = open_engine(true).map_err(|_| NarrowingError::Failed)?;
    if narrowing_readiness(marker, sublayer_present(guard.engine))
        == NarrowingReadiness::NotInstalled
    {
        return Err(NarrowingError::NotInstalled);
    }
    specs
        .iter()
        .try_for_each(|spec| add_filter(guard.engine, sid, spec))
        .map_err(|_| NarrowingError::Failed)?;
    Ok(guard)
}

fn sid_condition(sid: PSID) -> FWPM_FILTER_CONDITION0 {
    let mut cond = FWPM_FILTER_CONDITION0 {
        fieldKey: FWPM_CONDITION_ALE_PACKAGE_ID,
        matchType: FWP_MATCH_EQUAL,
        ..Default::default()
    };
    cond.conditionValue.r#type = FWP_SID;
    cond.conditionValue.Anonymous = FWP_CONDITION_VALUE0_0 {
        sid: sid.0 as *mut SID,
    };
    cond
}

fn loopback_v4_condition() -> FWPM_FILTER_CONDITION0 {
    let mut cond = FWPM_FILTER_CONDITION0 {
        fieldKey: FWPM_CONDITION_IP_REMOTE_ADDRESS,
        matchType: FWP_MATCH_EQUAL,
        ..Default::default()
    };
    cond.conditionValue.r#type = FWP_UINT32;
    cond.conditionValue.Anonymous = FWP_CONDITION_VALUE0_0 {
        uint32: LOOPBACK_V4,
    };
    cond
}

fn remote_port_condition(port: u16) -> FWPM_FILTER_CONDITION0 {
    let mut cond = FWPM_FILTER_CONDITION0 {
        fieldKey: FWPM_CONDITION_IP_REMOTE_PORT,
        matchType: FWP_MATCH_EQUAL,
        ..Default::default()
    };
    cond.conditionValue.r#type = FWP_UINT16;
    cond.conditionValue.Anonymous = FWP_CONDITION_VALUE0_0 { uint16: port };
    cond
}

fn weight(value: u8) -> FWP_VALUE0 {
    FWP_VALUE0 {
        r#type: FWP_UINT8,
        Anonymous: FWP_VALUE0_0 { uint8: value },
    }
}

fn layer_key(layer: IpLayer) -> GUID {
    match layer {
        IpLayer::ConnectV4 => FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        IpLayer::ConnectV6 => FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    }
}

fn action_type(action: FilterAction) -> FWP_ACTION_TYPE {
    match action {
        FilterAction::Permit => FWP_ACTION_PERMIT,
        FilterAction::Block => FWP_ACTION_BLOCK,
    }
}

fn conditions_for(sid: PSID, spec: &FilterSpec) -> Vec<FWPM_FILTER_CONDITION0> {
    match spec.loopback_port {
        Some(port) => vec![
            sid_condition(sid),
            loopback_v4_condition(),
            remote_port_condition(port),
        ],
        None => vec![sid_condition(sid)],
    }
}

fn add_filter(engine: HANDLE, sid: PSID, spec: &FilterSpec) -> Result<()> {
    let mut conditions = conditions_for(sid, spec);
    let mut name = wide(FILTER_DISPLAY_NAME);
    let mut filter = FWPM_FILTER0 {
        layerKey: layer_key(spec.layer),
        subLayerKey: sublayer_key(),
        weight: weight(spec.weight),
        numFilterConditions: u32::try_from(conditions.len())?,
        filterCondition: conditions.as_mut_ptr(),
        action: FWPM_ACTION0 {
            r#type: action_type(spec.action),
            Anonymous: FWPM_ACTION0_0::default(),
        },
        ..Default::default()
    };
    filter.displayData.name = PWSTR(name.as_mut_ptr());
    let rc = unsafe { FwpmFilterAdd0(engine, &filter, None, None) };
    check(rc, "FwpmFilterAdd0")
}
