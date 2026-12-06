use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_LIMIT_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

struct KernelHandle(usize);

impl KernelHandle {
    fn take(raw: HANDLE) -> Self {
        Self(raw.0.expose_provenance())
    }

    fn raw(&self) -> HANDLE {
        HANDLE(std::ptr::with_exposed_provenance_mut(self.0))
    }
}

impl Drop for KernelHandle {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.raw()) };
    }
}

fn describe(failure: windows::core::Error) -> String {
    failure.message()
}

fn kill_on_close_limits() -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
            LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK,
            ..Default::default()
        },
        ..Default::default()
    }
}

fn kill_on_close_job() -> Result<KernelHandle, String> {
    let limits = kill_on_close_limits();
    let length = u32::try_from(std::mem::size_of_val(&limits))
        .map_err(|_| String::from("job limit structure is too large"))?;
    unsafe {
        let job = KernelHandle::take(CreateJobObjectW(None, None).map_err(describe)?);
        SetInformationJobObject(
            job.raw(),
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            length,
        )
        .map_err(describe)?;
        Ok(job)
    }
}

fn place_in_job(job: &KernelHandle, pid: u32) -> Result<(), String> {
    unsafe {
        let process = KernelHandle::take(
            OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid).map_err(describe)?,
        );
        AssignProcessToJobObject(job.raw(), process.raw()).map_err(describe)
    }
}

pub(crate) struct ProcessReaper {
    job: Option<KernelHandle>,
}

impl ProcessReaper {
    pub(crate) fn install() -> Self {
        match kill_on_close_job() {
            Ok(job) => Self { job: Some(job) },
            Err(reason) => {
                tracing::warn!("[engine] child processes will not be tied to the app: {reason}");
                Self { job: None }
            }
        }
    }

    pub(crate) fn adopt(&self, pid: u32) -> Result<(), String> {
        let job = self
            .job
            .as_ref()
            .ok_or_else(|| String::from("no kill-on-close job is available"))?;
        place_in_job(job, pid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kill_on_close_job_can_be_created() {
        assert!(kill_on_close_job().is_ok());
    }

    #[test]
    fn a_child_placed_in_the_job_dies_when_the_job_is_dropped() {
        let reaper = ProcessReaper::install();
        let mut child = std::process::Command::new("cmd")
            .args(["/C", "ping", "-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn child");
        reaper.adopt(child.id()).expect("adopt child");
        drop(reaper);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let exited = loop {
            if child.try_wait().expect("poll child").is_some() {
                break true;
            }
            if std::time::Instant::now() > deadline {
                break false;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        if !exited {
            let _ = child.kill();
        }
        assert!(exited, "the child outlived the job");
    }

    #[test]
    fn adopting_without_a_job_is_an_error() {
        let reaper = ProcessReaper { job: None };
        assert!(reaper.adopt(std::process::id()).is_err());
    }
}
