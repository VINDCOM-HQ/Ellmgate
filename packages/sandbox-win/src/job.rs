use crate::args::Mode;
use anyhow::{bail, Context, Result};
use std::ffi::c_void;
use std::mem::size_of;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicUIRestrictions,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    JOBOBJECTINFOCLASS, JOBOBJECT_BASIC_LIMIT_INFORMATION, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_UILIMIT,
    JOB_OBJECT_UILIMIT_DESKTOP, JOB_OBJECT_UILIMIT_DISPLAYSETTINGS, JOB_OBJECT_UILIMIT_EXITWINDOWS,
    JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
    JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
};

const MAX_ACTIVE_PROCESSES: u32 = 32;

const STRICT_JOB_MEMORY_LIMIT: usize = 1 << 30;

pub fn ui_restrictions() -> JOB_OBJECT_UILIMIT {
    JOB_OBJECT_UILIMIT_DESKTOP
        | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
        | JOB_OBJECT_UILIMIT_EXITWINDOWS
        | JOB_OBJECT_UILIMIT_GLOBALATOMS
        | JOB_OBJECT_UILIMIT_HANDLES
        | JOB_OBJECT_UILIMIT_READCLIPBOARD
        | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
        | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
}

fn process_limits(mode: Mode) -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    let strict = mode == Mode::Strict;
    let always = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    let memory_cap = if strict {
        JOB_OBJECT_LIMIT_JOB_MEMORY
    } else {
        Default::default()
    };
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
            LimitFlags: always | memory_cap,
            ActiveProcessLimit: MAX_ACTIVE_PROCESSES,
            ..Default::default()
        },
        JobMemoryLimit: if strict { STRICT_JOB_MEMORY_LIMIT } else { 0 },
        ..Default::default()
    }
}

fn byte_length<T>() -> Result<u32> {
    u32::try_from(size_of::<T>()).context("job information block is too large")
}

pub struct JobObject {
    handle: HANDLE,
}

impl JobObject {
    pub fn create(mode: Mode) -> Result<Self> {
        let handle = unsafe { CreateJobObjectW(None, None) }.context("CreateJobObjectW failed")?;
        let job = Self { handle };
        job.set_information(
            JobObjectExtendedLimitInformation,
            &process_limits(mode),
            "process limits",
        )?;
        job.restrict_ui()?;
        Ok(job)
    }

    pub fn assign(&self, process: HANDLE) -> Result<()> {
        unsafe { AssignProcessToJobObject(self.handle, process) }
            .context("AssignProcessToJobObject failed")
    }

    pub fn applied_ui_restrictions(&self) -> Result<JOB_OBJECT_UILIMIT> {
        let mut granted = JOBOBJECT_BASIC_UI_RESTRICTIONS::default();
        let length = byte_length::<JOBOBJECT_BASIC_UI_RESTRICTIONS>()?;
        let target = std::ptr::from_mut(&mut granted).cast::<c_void>();
        unsafe {
            QueryInformationJobObject(
                self.handle,
                JobObjectBasicUIRestrictions,
                target,
                length,
                None,
            )
        }
        .context("QueryInformationJobObject (UI restrictions) failed")?;
        Ok(granted.UIRestrictionsClass)
    }

    fn restrict_ui(&self) -> Result<()> {
        let wanted = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: ui_restrictions(),
        };
        self.set_information(JobObjectBasicUIRestrictions, &wanted, "UI restrictions")?;
        if self.applied_ui_restrictions()? != ui_restrictions() {
            bail!("job UI restrictions were not applied");
        }
        Ok(())
    }

    fn set_information<T>(&self, class: JOBOBJECTINFOCLASS, block: &T, what: &str) -> Result<()> {
        let length = byte_length::<T>()?;
        let source = std::ptr::from_ref(block).cast::<c_void>();
        unsafe { SetInformationJobObject(self.handle, class, source, length) }
            .with_context(|| format!("SetInformationJobObject ({what}) failed"))
    }
}

impl Drop for JobObject {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.handle) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sandbox_job_restricts_desktop_clipboard_atoms_handles_and_system_settings() {
        for mode in [Mode::Workspace, Mode::Strict] {
            let job = JobObject::create(mode).expect("job creation should succeed");
            assert_eq!(
                job.applied_ui_restrictions().expect("query should succeed"),
                ui_restrictions()
            );
        }
    }

    #[test]
    fn only_strict_jobs_cap_memory() {
        let strict = process_limits(Mode::Strict);
        let workspace = process_limits(Mode::Workspace);
        assert_eq!(strict.JobMemoryLimit, STRICT_JOB_MEMORY_LIMIT);
        assert_eq!(workspace.JobMemoryLimit, 0);
        assert!(strict
            .BasicLimitInformation
            .LimitFlags
            .contains(JOB_OBJECT_LIMIT_JOB_MEMORY));
        assert!(!workspace
            .BasicLimitInformation
            .LimitFlags
            .contains(JOB_OBJECT_LIMIT_JOB_MEMORY));
    }

    #[test]
    fn every_job_kills_children_on_close_and_caps_process_count() {
        let wanted = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        for mode in [Mode::Workspace, Mode::Strict] {
            let basic = process_limits(mode).BasicLimitInformation;
            assert!(basic.LimitFlags.contains(wanted));
            assert_eq!(basic.ActiveProcessLimit, MAX_ACTIVE_PROCESSES);
        }
    }
}
