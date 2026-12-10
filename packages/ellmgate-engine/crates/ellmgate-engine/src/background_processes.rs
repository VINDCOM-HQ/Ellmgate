use std::sync::{Mutex, OnceLock, PoisonError};

use ellmgate_engine_api::session::BackgroundProcess;
use ellmgate_engine_api::timestamp::Timestamp;

use crate::tools::process_tree::Survivors;

pub(crate) fn max_per_session() -> usize {
    crate::capability::controls::background_process_cap()
}
const MAX_DESCRIPTION_CHARS: usize = 200;
const ID_PREFIX: &str = "bp_";
const ID_RANDOM_BYTES: usize = 8;

struct Entry {
    id: String,
    session_id: String,
    description: String,
    started_at_ms: u64,
    survivors: Survivors,
}

fn registry() -> &'static Mutex<Vec<Entry>> {
    static REGISTRY: OnceLock<Mutex<Vec<Entry>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

fn locked() -> std::sync::MutexGuard<'static, Vec<Entry>> {
    registry().lock().unwrap_or_else(PoisonError::into_inner)
}

fn pruned(entries: &mut Vec<Entry>) {
    entries.retain(|entry| entry.survivors.running());
}

fn mint_id() -> String {
    let mut random = [0u8; ID_RANDOM_BYTES];
    match getrandom::getrandom(&mut random) {
        Ok(()) => format!("{ID_PREFIX}{}", hex::encode(random)),
        Err(_) => format!(
            "{ID_PREFIX}{}",
            hex::encode(crate::clock::now_ms().to_be_bytes())
        ),
    }
}

fn shown_description(description: &str) -> String {
    let single_line: String = description
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    single_line
        .trim()
        .chars()
        .take(MAX_DESCRIPTION_CHARS)
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Recorded {
    Kept { id: String },
    OverCap,
    Unowned,
}

impl Recorded {
    pub(crate) fn note(&self) -> String {
        match self {
            Recorded::Kept { id } => format!(
                "\n\n<bash_metadata>\nThis command left processes running in the background ({id}). They keep running after the command and the turn end; the person can see and stop them.\n</bash_metadata>"
            ),
            Recorded::OverCap => format!(
                "\n\n<bash_metadata>\nThis command tried to leave processes running in the background, but this session already has {cap} background processes, the most allowed, so they were stopped. Ask the person to stop one of the session's background processes first.\n</bash_metadata>",
                cap = max_per_session()
            ),
            Recorded::Unowned => String::from(
                "

<bash_metadata>
This command tried to leave processes running in the background, but it does not belong to a chat session, so they were stopped.
</bash_metadata>",
            ),
        }
    }
}

pub(crate) fn stop_unowned(survivors: &Survivors) -> Recorded {
    survivors.stop();
    tracing::warn!(
        pid = survivors.pid(),
        "a command that belongs to no session left processes running; they were stopped"
    );
    Recorded::Unowned
}

pub(crate) fn record(session_id: &str, description: &str, survivors: Survivors) -> Recorded {
    let mut entries = locked();
    pruned(&mut entries);
    let held = entries
        .iter()
        .filter(|entry| entry.session_id == session_id)
        .count();
    let cap = max_per_session();
    if held >= cap {
        survivors.stop();
        tracing::warn!(
            session_id,
            cap,
            "a command's background processes were stopped because the session is at its cap"
        );
        return Recorded::OverCap;
    }
    let id = mint_id();
    entries.push(Entry {
        id: id.clone(),
        session_id: session_id.to_string(),
        description: shown_description(description),
        started_at_ms: crate::clock::now_ms(),
        survivors,
    });
    Recorded::Kept { id }
}

pub(crate) fn list(session_id: &str) -> Vec<BackgroundProcess> {
    let mut entries = locked();
    pruned(&mut entries);
    entries
        .iter()
        .filter(|entry| entry.session_id == session_id)
        .map(|entry| BackgroundProcess {
            id: entry.id.clone(),
            session_id: entry.session_id.clone(),
            pid: u64::from(entry.survivors.pid()),
            description: entry.description.clone(),
            started_at: Timestamp::from_millis(entry.started_at_ms),
        })
        .collect()
}

pub(crate) fn stop(session_id: &str, id: &str) -> bool {
    let mut entries = locked();
    let Some(index) = entries
        .iter()
        .position(|entry| entry.session_id == session_id && entry.id == id)
    else {
        return false;
    };
    let entry = entries.remove(index);
    entry.survivors.stop();
    tracing::info!(
        session_id,
        background_process = id,
        "the person stopped a background process"
    );
    true
}

#[cfg(test)]
pub(crate) mod tests_support {
    use std::process::{Command, Stdio};

    use crate::tools::process_tree::{Survivors, contain, left_running, own_group};

    fn detaching_command() -> Command {
        if cfg!(windows) {
            let mut command = Command::new("cmd.exe");
            command.args(["/C", "start /B ping -n 60 127.0.0.1 >NUL"]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "sleep 60 >/dev/null 2>&1 &"]);
            command
        }
    }

    pub(crate) fn detached_survivors() -> Survivors {
        let mut command = detaching_command();
        own_group(&mut command);
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start a command that detaches");
        let containment = contain(&child);
        let _ = child.wait();
        left_running(containment).expect("the detached process outlives its command")
    }
}

#[cfg(test)]
#[path = "background_processes_tests.rs"]
mod tests;
