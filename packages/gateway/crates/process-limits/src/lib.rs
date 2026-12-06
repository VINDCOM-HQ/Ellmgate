#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessLimits {
    pub cpu_seconds: u64,
    pub cpu_grace_seconds: u64,
    pub address_space_bytes: u64,
}

impl ProcessLimits {
    #[must_use]
    pub fn cpu_kill_seconds(&self) -> u64 {
        self.cpu_seconds.saturating_add(self.cpu_grace_seconds)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum LimitError {
    #[error("the operating system refused to apply process limits: {0}")]
    Refused(String),
}

#[cfg(unix)]
mod platform {
    use super::{LimitError, ProcessLimits};

    fn lower(resource: rlimit::Resource, soft: u64, hard: u64) -> Result<(), LimitError> {
        let (_, current_hard) =
            rlimit::getrlimit(resource).map_err(|error| LimitError::Refused(error.to_string()))?;
        rlimit::setrlimit(resource, soft.min(current_hard), hard.min(current_hard))
            .map_err(|error| LimitError::Refused(error.to_string()))
    }

    pub(super) fn apply(limits: ProcessLimits) -> Result<(), LimitError> {
        lower(
            rlimit::Resource::CPU,
            limits.cpu_seconds,
            limits.cpu_kill_seconds(),
        )?;
        if cfg!(target_os = "linux") {
            lower(
                rlimit::Resource::AS,
                limits.address_space_bytes,
                limits.address_space_bytes,
            )?;
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use super::{LimitError, ProcessLimits};
    use std::ffi::c_void;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        JOB_OBJECT_LIMIT_PROCESS_TIME, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    const HUNDRED_NANOSECONDS_PER_SECOND: i64 = 10_000_000;

    fn refused(step: &str) -> LimitError {
        LimitError::Refused(format!(
            "{step} failed: {}",
            std::io::Error::last_os_error()
        ))
    }

    fn extended_limits(limits: ProcessLimits) -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_PROCESS_TIME | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        info.BasicLimitInformation.PerProcessUserTimeLimit =
            i64::try_from(limits.cpu_kill_seconds())
                .unwrap_or(i64::MAX / HUNDRED_NANOSECONDS_PER_SECOND)
                .saturating_mul(HUNDRED_NANOSECONDS_PER_SECOND);
        info.ProcessMemoryLimit = usize::try_from(limits.address_space_bytes).unwrap_or(usize::MAX);
        info
    }

    pub(super) fn apply(limits: ProcessLimits) -> Result<(), LimitError> {
        let info = extended_limits(limits);
        let size = u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
            .map_err(|_| LimitError::Refused("job limit structure size".to_string()))?;
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(refused("CreateJobObjectW"));
        }
        let configured = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast::<c_void>(),
                size,
            )
        };
        if configured == 0 {
            return Err(refused("SetInformationJobObject"));
        }
        if unsafe { AssignProcessToJobObject(job, GetCurrentProcess()) } == 0 {
            return Err(refused("AssignProcessToJobObject"));
        }
        Ok(())
    }
}

#[cfg(not(any(unix, windows)))]
mod platform {
    use super::{LimitError, ProcessLimits};

    pub(super) fn apply(_limits: ProcessLimits) -> Result<(), LimitError> {
        Err(LimitError::Refused(
            "process limits are not supported on this platform".to_string(),
        ))
    }
}

pub fn apply(limits: ProcessLimits) -> Result<(), LimitError> {
    platform::apply(limits)
}
