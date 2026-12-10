use std::collections::VecDeque;
use std::io::Read;
#[cfg(windows)]
use std::process::Stdio;
use std::process::{Child, Command};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use super::output_cap::MAX_TOOL_OUTPUT_BYTES;

const CHUNK: usize = 8192;
const NOTE_ROOM: usize = 512;
const HEAD_BYTES: usize = MAX_TOOL_OUTPUT_BYTES - MAX_TOOL_OUTPUT_BYTES / 4;
const TAIL_BYTES: usize = MAX_TOOL_OUTPUT_BYTES / 4 - NOTE_ROOM;

pub(crate) fn own_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(unix))]
    {
        let _ = command;
    }
}

pub(crate) fn no_new_privileges(command: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        let set = || rustix::thread::set_no_new_privs(true).map_err(std::io::Error::from);
        unsafe { command.pre_exec(set) };
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = command;
    }
}

#[cfg(windows)]
fn end_descendants(child: &Child) {
    let system_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let taskkill = std::path::Path::new(&system_root)
        .join("System32")
        .join("taskkill.exe");
    let _ = Command::new(taskkill)
        .args(["/PID", &child.id().to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(unix)]
fn end_descendants(child: &Child) {
    use rustix::process::{Pid, Signal, kill_process_group};
    if let Some(group) = i32::try_from(child.id()).ok().and_then(Pid::from_raw) {
        let _ = kill_process_group(group, Signal::KILL);
    }
}

#[cfg(not(any(unix, windows)))]
fn end_descendants(_child: &Child) {}

pub(crate) fn end(child: &mut Child) {
    end_descendants(child);
    let _ = child.kill();
    let _ = child.wait();
}

pub(crate) struct Containment {
    #[cfg(windows)]
    job: Option<ellmgate_local_storage::process_job::ProcessJob>,
    #[cfg(unix)]
    group: Option<GroupIds>,
    pid: u32,
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GroupIds {
    pub(crate) group: i32,
    pub(crate) session: Option<i32>,
}

#[cfg(test)]
impl Containment {
    pub(crate) fn holds_a_job(&self) -> bool {
        #[cfg(windows)]
        {
            self.job.is_some()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }
}

#[cfg(windows)]
pub(crate) fn contain(child: &Child) -> Containment {
    Containment {
        job: ellmgate_local_storage::process_job::ProcessJob::contain(child).ok(),
        pid: child.id(),
    }
}

#[cfg(unix)]
pub(crate) fn contain(child: &Child) -> Containment {
    use rustix::process::{Pid, getsid};
    let pid = i32::try_from(child.id()).ok().and_then(Pid::from_raw);
    Containment {
        group: pid.map(|pid| GroupIds {
            group: pid.as_raw_nonzero().get(),
            session: getsid(Some(pid))
                .ok()
                .map(|session| session.as_raw_nonzero().get()),
        }),
        pid: child.id(),
    }
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn contain(child: &Child) -> Containment {
    Containment { pid: child.id() }
}

pub(crate) fn end_contained(child: &mut Child, containment: &Containment) {
    #[cfg(windows)]
    if let Some(job) = &containment.job {
        let _ = job.terminate();
    }
    #[cfg(not(windows))]
    let _ = containment;
    end(child);
}

#[cfg(any(test, unix))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Member {
    pub(crate) pid: i32,
    pub(crate) start: u64,
}

#[cfg(any(test, target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct StatLine {
    pub(crate) group: i32,
    pub(crate) start: u64,
    pub(crate) zombie: bool,
}

#[cfg(any(test, target_os = "linux"))]
pub(crate) fn parse_stat(stat: &str) -> Option<StatLine> {
    let after = stat.get(stat.rfind(')')? + 1..)?;
    let fields: Vec<&str> = after.split_whitespace().collect();
    Some(StatLine {
        group: fields.get(2)?.parse().ok()?,
        start: fields.get(19)?.parse().ok()?,
        zombie: *fields.first()? == "Z",
    })
}

#[cfg(any(test, unix))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Tracking {
    Unknown,
    Members(Vec<Member>),
    Gone,
}

#[cfg(any(test, unix))]
impl Tracking {
    pub(crate) fn verified(&self) -> bool {
        !matches!(self, Tracking::Gone)
    }
}

#[cfg(any(test, unix))]
pub(crate) fn advance(tracking: &Tracking, current: Option<Vec<Member>>) -> Tracking {
    match (tracking, current) {
        (Tracking::Members(known), Some(current)) => {
            if current.iter().any(|member| known.contains(member)) {
                Tracking::Members(current)
            } else {
                Tracking::Gone
            }
        }
        (tracking, _) => tracking.clone(),
    }
}

#[cfg(target_os = "linux")]
fn members_of(group: i32) -> Option<Vec<Member>> {
    let entries = std::fs::read_dir("/proc").ok()?;
    Some(
        entries
            .flatten()
            .filter_map(|entry| {
                let pid: i32 = entry.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(entry.path().join("stat")).ok()?;
                let line = parse_stat(&stat)?;
                (line.group == group && !line.zombie).then_some(Member {
                    pid,
                    start: line.start,
                })
            })
            .collect(),
    )
}

#[cfg(all(unix, not(target_os = "linux")))]
fn members_of(_group: i32) -> Option<Vec<Member>> {
    None
}

#[cfg(unix)]
fn leader_pid_taken(group: i32) -> bool {
    use rustix::process::{Pid, getpgid};
    match Pid::from_raw(group) {
        Some(pid) => !matches!(getpgid(Some(pid)), Err(rustix::io::Errno::SRCH)),
        None => true,
    }
}

#[cfg(unix)]
fn first_tracking(group: i32) -> Tracking {
    match members_of(group) {
        Some(members) if !members.is_empty() => Tracking::Members(members),
        _ => Tracking::Unknown,
    }
}

pub(crate) struct Survivors {
    #[cfg(windows)]
    job: ellmgate_local_storage::process_job::ProcessJob,
    #[cfg(unix)]
    ids: GroupIds,
    #[cfg(unix)]
    tracking: Mutex<Tracking>,
    pid: u32,
}

impl Survivors {
    pub(crate) fn pid(&self) -> u32 {
        self.pid
    }

    #[cfg(windows)]
    pub(crate) fn running(&self) -> bool {
        self.job.active_processes().is_ok_and(|count| count > 0)
    }

    #[cfg(unix)]
    fn genuine(&self) -> bool {
        if leader_pid_taken(self.ids.group) {
            return false;
        }
        let mut tracking = self.tracking.lock().unwrap_or_else(PoisonError::into_inner);
        if !matches!(*tracking, Tracking::Members(_)) {
            return tracking.verified();
        }
        let Some(current) = members_of(self.ids.group) else {
            return false;
        };
        *tracking = advance(&tracking, Some(current));
        tracking.verified()
    }

    #[cfg(unix)]
    pub(crate) fn running(&self) -> bool {
        self.genuine()
            && rustix::process::Pid::from_raw(self.ids.group)
                .is_some_and(|group| rustix::process::test_kill_process_group(group).is_ok())
    }

    #[cfg(not(any(unix, windows)))]
    pub(crate) fn running(&self) -> bool {
        false
    }

    #[cfg(windows)]
    pub(crate) fn stop(&self) {
        let _ = self.job.terminate();
    }

    #[cfg(unix)]
    pub(crate) fn stop(&self) {
        use rustix::process::{Pid, Signal, kill_process_group};
        if !self.genuine() {
            return;
        }
        if let Some(group) = Pid::from_raw(self.ids.group) {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }

    #[cfg(not(any(unix, windows)))]
    pub(crate) fn stop(&self) {}
}

#[cfg(windows)]
pub(crate) fn left_running(containment: Containment) -> Option<Survivors> {
    let job = containment.job?;
    let _ = job.keep_processes_on_close();
    let survivors = Survivors {
        job,
        pid: containment.pid,
    };
    survivors.running().then_some(survivors)
}

#[cfg(unix)]
pub(crate) fn left_running(containment: Containment) -> Option<Survivors> {
    let ids = containment.group?;
    let survivors = Survivors {
        ids,
        tracking: Mutex::new(first_tracking(ids.group)),
        pid: containment.pid,
    };
    survivors.running().then_some(survivors)
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn left_running(_containment: Containment) -> Option<Survivors> {
    None
}

#[derive(Default)]
struct Kept {
    head: Vec<u8>,
    tail: VecDeque<u8>,
    total: usize,
}

impl Kept {
    fn push(&mut self, bytes: &[u8]) {
        self.total = self.total.saturating_add(bytes.len());
        let room = HEAD_BYTES.saturating_sub(self.head.len()).min(bytes.len());
        let (into_head, rest) = bytes.split_at(room);
        self.head.extend_from_slice(into_head);
        self.tail.extend(rest);
        let over = self.tail.len().saturating_sub(TAIL_BYTES);
        self.tail.drain(..over);
    }

    fn into_bytes(self) -> Vec<u8> {
        let left_out = self.total - self.head.len() - self.tail.len();
        let mut bytes = self.head;
        if left_out > 0 {
            bytes.extend_from_slice(
                format!(
                    "

[{left_out} bytes of this command's output were left out here: it wrote {} bytes and the engine keeps at most {MAX_TOOL_OUTPUT_BYTES} bytes of each output stream, its start and its end.]

",
                    self.total
                )
                .as_bytes(),
            );
        }
        bytes.extend(self.tail);
        bytes
    }
}

pub(crate) struct Capture {
    kept: Arc<Mutex<Kept>>,
    finished: mpsc::Receiver<()>,
}

pub(crate) fn capture<R: Read + Send + 'static>(stream: Option<R>) -> Capture {
    let kept = Arc::new(Mutex::new(Kept::default()));
    let (done, finished) = mpsc::channel();
    let sink = Arc::clone(&kept);
    thread::spawn(move || {
        if let Some(mut stream) = stream {
            let mut chunk = [0u8; CHUNK];
            while let Ok(read) = stream.read(&mut chunk) {
                if read == 0 {
                    break;
                }
                sink.lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(&chunk[..read]);
            }
        }
        let _ = done.send(());
    });
    Capture { kept, finished }
}

impl Capture {
    pub(crate) fn collect(self, grace: Option<Duration>) -> Vec<u8> {
        let _ = match grace {
            Some(limit) => self.finished.recv_timeout(limit).map_err(|_| ()),
            None => self.finished.recv().map_err(|_| ()),
        };
        std::mem::take(&mut *self.kept.lock().unwrap_or_else(PoisonError::into_inner)).into_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        HEAD_BYTES, Kept, MAX_TOOL_OUTPUT_BYTES, Member, StatLine, TAIL_BYTES, Tracking, advance,
        capture, contain, end, end_contained, left_running, own_group, parse_stat,
    };
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn long_running_parent() -> Command {
        if cfg!(windows) {
            let mut command = Command::new("powershell.exe");
            command.args([
                "-NoProfile",
                "-Command",
                "Write-Output started; Start-Process -NoNewWindow -Wait powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30'",
            ]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "echo started; sleep 30; echo never"]);
            command
        }
    }

    #[test]
    fn ending_a_command_also_ends_the_children_holding_its_output_open() {
        let mut command = long_running_parent();
        own_group(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn");
        let out = capture(child.stdout.take());
        let err = capture(child.stderr.take());
        std::thread::sleep(Duration::from_millis(1500));
        let started = Instant::now();
        end(&mut child);
        let stdout = out.collect(Some(Duration::from_secs(2)));
        let _ = err.collect(Some(Duration::from_secs(2)));
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "took {:?}",
            started.elapsed()
        );
        assert!(String::from_utf8_lossy(&stdout).contains("started"));
    }

    #[test]
    fn ending_a_contained_command_ends_its_whole_tree() {
        let mut command = long_running_parent();
        own_group(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn");
        let containment = contain(&child);
        assert_eq!(containment.holds_a_job(), cfg!(windows));
        let out = capture(child.stdout.take());
        let err = capture(child.stderr.take());
        std::thread::sleep(Duration::from_millis(1500));
        let started = Instant::now();
        end_contained(&mut child, &containment);
        let stdout = out.collect(Some(Duration::from_secs(2)));
        let _ = err.collect(Some(Duration::from_secs(2)));
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "took {:?}",
            started.elapsed()
        );
        assert!(String::from_utf8_lossy(&stdout).contains("started"));
    }

    fn detaching_parent() -> Command {
        if cfg!(windows) {
            let mut command = Command::new("powershell.exe");
            command.args([
                "-NoProfile",
                "-Command",
                "Start-Process -WindowStyle Hidden powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 30'",
            ]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "sleep 30 >/dev/null 2>&1 &"]);
            command
        }
    }

    #[test]
    fn a_command_that_leaves_a_process_running_hands_back_its_survivors() {
        let mut command = detaching_parent();
        own_group(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn");
        let containment = contain(&child);
        let _ = child.wait();
        let survivors = left_running(containment).expect("the detached process is still running");
        assert!(survivors.running());
        survivors.stop();
        let started = Instant::now();
        while survivors.running() {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    #[test]
    fn a_command_that_leaves_nothing_running_has_no_survivors() {
        let mut command = if cfg!(windows) {
            let mut command = Command::new("cmd.exe");
            command.args(["/C", "echo done"]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "echo done"]);
            command
        };
        own_group(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .expect("spawn");
        let containment = contain(&child);
        let _ = child.wait();
        assert!(left_running(containment).is_none());
    }

    #[test]
    fn a_finished_command_hands_back_all_of_its_output() {
        let mut command = if cfg!(windows) {
            let mut command = Command::new("cmd.exe");
            command.args(["/C", "echo done"]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "echo done"]);
            command
        };
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn");
        let out = capture(child.stdout.take());
        let _ = child.wait();
        assert_eq!(String::from_utf8_lossy(&out.collect(None)).trim(), "done");
    }

    #[test]
    fn a_proc_stat_line_gives_the_group_start_time_and_state() {
        let line = "4242 (odd (name) x) S 1 4200 4200 0 -1 4194560 100 0 0 0 0 0 0 0 20 0 1 0 987654 1000 10";
        assert_eq!(
            parse_stat(line),
            Some(StatLine {
                group: 4200,
                start: 987_654,
                zombie: false
            })
        );
        let zombie = "17 (gone) Z 1 4200 4200 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 55 0 0";
        assert_eq!(parse_stat(zombie).map(|line| line.zombie), Some(true));
        assert_eq!(parse_stat("17 (short) S 1"), None);
        assert_eq!(parse_stat("no parenthesis"), None);
    }

    #[test]
    fn a_group_is_signalled_only_while_a_member_it_was_recorded_with_lives() {
        let first = Member {
            pid: 10,
            start: 100,
        };
        let worker = Member {
            pid: 11,
            start: 120,
        };
        let reused = Member {
            pid: 10,
            start: 900,
        };
        let tracking = Tracking::Members(vec![first]);
        let grown = advance(&tracking, Some(vec![first, worker]));
        assert_eq!(grown, Tracking::Members(vec![first, worker]));
        assert!(grown.verified());
        let handed_on = advance(&grown, Some(vec![worker]));
        assert_eq!(handed_on, Tracking::Members(vec![worker]));
        assert_eq!(advance(&handed_on, Some(vec![reused])), Tracking::Gone);
        assert_eq!(advance(&handed_on, Some(Vec::new())), Tracking::Gone);
        assert!(!Tracking::Gone.verified());
        assert_eq!(advance(&Tracking::Gone, Some(vec![worker])), Tracking::Gone);
        assert_eq!(advance(&handed_on, None), handed_on);
        assert!(Tracking::Unknown.verified());
        assert_eq!(
            advance(&Tracking::Unknown, Some(vec![worker])),
            Tracking::Unknown
        );
    }

    #[test]
    fn output_within_the_cap_is_kept_whole() {
        let mut kept = Kept::default();
        kept.push(b"first ");
        kept.push(b"second");
        assert_eq!(kept.into_bytes(), b"first second");
    }

    #[test]
    fn output_over_the_cap_keeps_its_start_and_end_and_says_what_was_left_out() {
        let mut kept = Kept::default();
        let total = 10 * 1024 * 1024;
        let mut written = 0;
        while written < total {
            let chunk: Vec<u8> = (0..8192)
                .map(|index| b'a' + ((written + index) % 26) as u8)
                .collect();
            kept.push(&chunk);
            written += chunk.len();
        }
        kept.push(b"END-MARKER");
        let bytes = kept.into_bytes();
        assert!(bytes.len() <= MAX_TOOL_OUTPUT_BYTES, "{}", bytes.len());
        assert!(bytes.starts_with(b"abcdefghij"));
        assert!(bytes.ends_with(b"END-MARKER"));
        let text = String::from_utf8_lossy(&bytes);
        let left_out = written + 10 - HEAD_BYTES - TAIL_BYTES;
        assert!(
            text.contains(&format!(
                "[{left_out} bytes of this command's output were left out here: it wrote {} bytes",
                written + 10
            )),
            "{}",
            &text[HEAD_BYTES..HEAD_BYTES + 300]
        );
    }

    #[test]
    fn a_command_that_writes_a_lot_is_captured_within_the_cap() {
        let mut command = if cfg!(windows) {
            let mut command = Command::new("powershell.exe");
            command.args([
                "-NoProfile",
                "-Command",
                "[Console]::Out.Write('x' * 2000000); [Console]::Out.Write('DONE')",
            ]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "head -c 2000000 /dev/zero | tr '\\0' x; printf DONE"]);
            command
        };
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn");
        let out = capture(child.stdout.take());
        let _ = child.wait();
        let bytes = out.collect(None);
        assert!(bytes.len() <= MAX_TOOL_OUTPUT_BYTES, "{}", bytes.len());
        assert!(bytes.ends_with(b"DONE"));
        assert!(String::from_utf8_lossy(&bytes).contains("were left out here"));
    }
}
