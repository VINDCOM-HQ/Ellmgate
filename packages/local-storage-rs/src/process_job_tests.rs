use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use windows_sys::Win32::System::JobObjects::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

use super::{ProcessJob, limits};

fn powershell(script: &str) -> std::process::Child {
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start powershell")
}

fn wait_for_exit(child: &mut std::process::Child, limit: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < limit {
        if child.try_wait().expect("query child").is_some() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    false
}

#[test]
fn terminating_the_job_ends_the_contained_process() {
    let mut child = powershell("Start-Sleep -Seconds 30");
    let job = ProcessJob::contain(&child).expect("contain the child");
    job.terminate().expect("terminate the job");
    assert!(wait_for_exit(&mut child, Duration::from_secs(10)));
}

#[test]
fn closing_the_job_ends_the_process_unless_kill_on_close_was_cleared() {
    let mut child = powershell("Start-Sleep -Seconds 30");
    let job = ProcessJob::contain(&child).expect("contain the child");
    drop(job);
    assert!(wait_for_exit(&mut child, Duration::from_secs(10)));

    let mut kept = powershell("Start-Sleep -Seconds 2");
    let job = ProcessJob::contain(&kept).expect("contain the child");
    job.keep_processes_on_close().expect("clear kill-on-close");
    drop(job);
    assert!(!wait_for_exit(&mut kept, Duration::from_millis(500)));
    let _ = kept.kill();
    let _ = kept.wait();
}

#[test]
fn a_kept_job_still_counts_and_ends_its_processes() {
    let mut child = powershell("Start-Sleep -Seconds 30");
    let job = ProcessJob::contain(&child).expect("contain the child");
    job.keep_processes_on_close().expect("clear kill-on-close");
    assert_eq!(job.active_processes().expect("count the job"), 1);
    job.terminate().expect("terminate the job");
    assert!(wait_for_exit(&mut child, Duration::from_secs(10)));
    let started = Instant::now();
    while job.active_processes().expect("count the job") > 0 {
        assert!(started.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn the_job_limits_set_only_the_kill_on_close_flag() {
    let enabled = limits(true);
    let disabled = limits(false);
    assert_eq!(
        enabled.BasicLimitInformation.LimitFlags,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    );
    assert_eq!(disabled.BasicLimitInformation.LimitFlags, 0);
    for built in [enabled, disabled] {
        let basic = built.BasicLimitInformation;
        assert_eq!(basic.PerProcessUserTimeLimit, 0);
        assert_eq!(basic.PerJobUserTimeLimit, 0);
        assert_eq!(basic.MinimumWorkingSetSize, 0);
        assert_eq!(basic.MaximumWorkingSetSize, 0);
        assert_eq!(basic.ActiveProcessLimit, 0);
        assert_eq!(basic.Affinity, 0);
        assert_eq!(basic.PriorityClass, 0);
        assert_eq!(basic.SchedulingClass, 0);
        assert_eq!(built.IoInfo.ReadOperationCount, 0);
        assert_eq!(built.ProcessMemoryLimit, 0);
        assert_eq!(built.JobMemoryLimit, 0);
        assert_eq!(built.PeakProcessMemoryUsed, 0);
        assert_eq!(built.PeakJobMemoryUsed, 0);
    }
}
