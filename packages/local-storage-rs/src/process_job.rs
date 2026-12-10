use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_LIMIT_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject,
};

const TERMINATED_EXIT_CODE: u32 = 1;

fn limits(kill_on_close: bool) -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
            LimitFlags: if kill_on_close {
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            } else {
                0
            },
            ..JOBOBJECT_BASIC_LIMIT_INFORMATION::default()
        },
        ..JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default()
    }
}

pub struct ProcessJob {
    handle: OwnedHandle,
}

impl ProcessJob {
    pub fn contain(child: &std::process::Child) -> std::io::Result<Self> {
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let job = Self {
            handle: unsafe { OwnedHandle::from_raw_handle(raw) },
        };
        job.kill_on_close(true)?;
        let process: HANDLE = child.as_raw_handle();
        if unsafe { AssignProcessToJobObject(job.raw(), process) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }

    fn raw(&self) -> HANDLE {
        self.handle.as_raw_handle()
    }

    fn kill_on_close(&self, enabled: bool) -> std::io::Result<()> {
        let limits = limits(enabled);
        let size = u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
            .map_err(std::io::Error::other)?;
        let applied = unsafe {
            SetInformationJobObject(
                self.raw(),
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                size,
            )
        };
        if applied == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn terminate(&self) -> std::io::Result<()> {
        if unsafe { TerminateJobObject(self.raw(), TERMINATED_EXIT_CODE) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn keep_processes_on_close(&self) -> std::io::Result<()> {
        self.kill_on_close(false)
    }

    pub fn active_processes(&self) -> std::io::Result<u32> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION {
            TotalUserTime: 0,
            TotalKernelTime: 0,
            ThisPeriodTotalUserTime: 0,
            ThisPeriodTotalKernelTime: 0,
            TotalPageFaultCount: 0,
            TotalProcesses: 0,
            ActiveProcesses: 0,
            TotalTerminatedProcesses: 0,
        };
        let size = u32::try_from(std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>())
            .map_err(std::io::Error::other)?;
        let queried = unsafe {
            QueryInformationJobObject(
                self.raw(),
                JobObjectBasicAccountingInformation,
                std::ptr::from_mut(&mut accounting).cast(),
                size,
                std::ptr::null_mut(),
            )
        };
        if queried == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(accounting.ActiveProcesses)
    }
}

#[cfg(test)]
#[path = "process_job_tests.rs"]
mod tests;
