use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use super::resolve::ProgramPin;
use super::scripts::{ScriptRead, current_text};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Pin {
    cwd: String,
    scripts: Vec<ScriptRead>,
    programs: Vec<ProgramPin>,
}

impl Pin {
    pub(crate) fn new(cwd: &str, scripts: Vec<ScriptRead>) -> Self {
        Self {
            cwd: cwd.to_string(),
            scripts,
            programs: Vec::new(),
        }
    }

    pub(crate) fn with_programs(self, programs: Vec<ProgramPin>) -> Self {
        Self { programs, ..self }
    }

    fn changed_program(&self) -> bool {
        let search = super::resolve::search_path();
        self.programs
            .iter()
            .any(|program| !program.still_holds(&search))
    }

    fn changed_script(&self) -> Option<&PathBuf> {
        self.scripts
            .iter()
            .find(|(path, body)| current_text(path) != *body)
            .map(|(path, _)| path)
    }
}

pub(crate) const FOLDER_CHANGED_MESSAGE: &str =
    "The command was not run: the folder it runs in changed after it was checked. Run it again.";
pub(crate) const SCRIPT_CHANGED_MESSAGE: &str =
    "The command was not run: a script it runs changed after it was checked. Run it again.";
pub(crate) const PROGRAM_CHANGED_MESSAGE: &str =
    "The command was not run: a program it runs changed after it was checked. Run it again.";
pub(crate) const UNCHECKED_MESSAGE: &str =
    "The command was not run: it was not checked against your organisation's policy.";

type Key = (String, String);

static PINS: OnceLock<Mutex<HashMap<Key, Vec<Pin>>>> = OnceLock::new();

fn pins() -> &'static Mutex<HashMap<Key, Vec<Pin>>> {
    PINS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(session_id: &str, command: &str) -> Key {
    (session_id.to_string(), command.to_string())
}

const KEPT_PER_COMMAND: usize = 8;

pub(crate) fn remember(session_id: &str, command: &str, pin: Pin) {
    let mut guard = pins()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let waiting = guard.entry(key(session_id, command)).or_default();
    waiting.push(pin);
    if waiting.len() > KEPT_PER_COMMAND {
        waiting.remove(0);
    }
}

enum Taken {
    Unchecked,
    Matched(Pin),
    OtherFolder,
}

fn take(session_id: &str, command: &str, cwd: &str) -> Taken {
    let mut guard = pins()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = key(session_id, command);
    let Some(waiting) = guard.get_mut(&entry) else {
        return Taken::Unchecked;
    };
    let taken = match waiting.iter().rposition(|pin| pin.cwd == cwd) {
        Some(index) => Taken::Matched(waiting.remove(index)),
        None => Taken::OtherFolder,
    };
    if waiting.is_empty() {
        guard.remove(&entry);
    }
    taken
}

pub(crate) fn verify(session_id: &str, command: &str, cwd: &str) -> anyhow::Result<()> {
    match take(session_id, command, cwd) {
        Taken::Unchecked if super::controls::active().is_empty() => Ok(()),
        Taken::Unchecked => Err(anyhow::anyhow!(UNCHECKED_MESSAGE)),
        Taken::OtherFolder => Err(anyhow::anyhow!(FOLDER_CHANGED_MESSAGE)),
        Taken::Matched(pin) => {
            if pin.changed_script().is_some() {
                Err(anyhow::anyhow!(SCRIPT_CHANGED_MESSAGE))
            } else if pin.changed_program() {
                Err(anyhow::anyhow!(PROGRAM_CHANGED_MESSAGE))
            } else {
                Ok(())
            }
        }
    }
}

#[cfg(test)]
#[path = "script_pins_tests.rs"]
mod tests;
