use anyhow::{bail, Context, Result};
use std::mem;
use windows::Win32::Security::{PSID, SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES};
use windows::Win32::System::Threading::{
    DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, UpdateProcThreadAttribute,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTUPINFOEXW,
    STARTUPINFOW,
};

pub struct AttributeList {
    buf: Vec<u8>,
    _caps: Box<SECURITY_CAPABILITIES>,
    _capabilities: Vec<SID_AND_ATTRIBUTES>,
    initialised: bool,
}

impl AttributeList {
    pub fn with_security_capabilities(
        app_container: PSID,
        capabilities: Vec<SID_AND_ATTRIBUTES>,
    ) -> Result<Self> {
        let mut capabilities = capabilities;
        let count = u32::try_from(capabilities.len()).context("too many capabilities")?;
        let caps_box = Box::new(SECURITY_CAPABILITIES {
            AppContainerSid: app_container,
            Capabilities: if capabilities.is_empty() {
                std::ptr::null_mut()
            } else {
                capabilities.as_mut_ptr()
            },
            CapabilityCount: count,
            Reserved: 0,
        });

        let mut size: usize = 0;
        let _ = unsafe {
            InitializeProcThreadAttributeList(
                LPPROC_THREAD_ATTRIBUTE_LIST(std::ptr::null_mut()),
                1,
                0,
                &mut size,
            )
        };
        if size == 0 {
            bail!("InitializeProcThreadAttributeList: failed to discover size");
        }

        let buf: Vec<u8> = vec![0u8; size];

        let mut out = Self {
            buf,
            _caps: caps_box,
            _capabilities: capabilities,
            initialised: false,
        };

        unsafe {
            InitializeProcThreadAttributeList(
                LPPROC_THREAD_ATTRIBUTE_LIST(out.buf.as_mut_ptr() as *mut _),
                1,
                0,
                &mut size,
            )
            .context("InitializeProcThreadAttributeList failed")?;
        }
        out.initialised = true;

        unsafe {
            UpdateProcThreadAttribute(
                LPPROC_THREAD_ATTRIBUTE_LIST(out.buf.as_mut_ptr() as *mut _),
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                Some(out._caps.as_ref() as *const _ as *const _),
                mem::size_of::<SECURITY_CAPABILITIES>(),
                None,
                None,
            )
            .context("UpdateProcThreadAttribute(SECURITY_CAPABILITIES) failed")?;
        }

        Ok(out)
    }

    pub fn startup_info_ex(&mut self) -> STARTUPINFOEXW {
        STARTUPINFOEXW {
            StartupInfo: STARTUPINFOW {
                cb: mem::size_of::<STARTUPINFOEXW>() as u32,
                ..STARTUPINFOW::default()
            },
            lpAttributeList: LPPROC_THREAD_ATTRIBUTE_LIST(self.buf.as_mut_ptr() as *mut _),
        }
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        if self.initialised {
            unsafe {
                DeleteProcThreadAttributeList(LPPROC_THREAD_ATTRIBUTE_LIST(
                    self.buf.as_mut_ptr() as *mut _
                ));
            }
        }
    }
}
