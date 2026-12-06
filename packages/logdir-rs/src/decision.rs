use std::ffi::OsString;
use std::io;

use crate::outcome::Outcome;

pub const CREATE_VERB: &str = "create";
pub const MARKER_NAME: &str = ".ellmgate-machine-logs";
pub const MARKER_CONTENT: &[u8] = b"ellmgate-machine-logs:v1\n";
pub const PRIVATE_MODE: u32 = 0o700;
const ROOT_UID: u32 = 0;
const GROUP_OR_OTHER_WRITE: u32 = 0o022;
const PERMISSION_BITS: u32 = 0o7777;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Caller {
    pub uid: u32,
    pub gid: u32,
}

impl Caller {
    pub fn folder_name(self) -> String {
        self.uid.to_string()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Entry {
    Missing,
    Directory { owner: u32, mode: u32 },
    Other,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Node {
    pub owner: u32,
    pub mode: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Marker {
    pub owner: u32,
    pub mode: u32,
    pub regular: bool,
    pub content: Vec<u8>,
}

pub trait LogRoot {
    fn inspect(&self, name: &str) -> io::Result<Entry>;
    fn create(&self, name: &str) -> io::Result<()>;
    fn hand_over(&self, name: &str, caller: Caller) -> io::Result<()>;
    fn discard(&self, name: &str) -> io::Result<()>;
}

pub fn is_create_request(arguments: &[OsString]) -> bool {
    matches!(arguments, [verb] if verb == CREATE_VERB)
}

pub fn check_root_path(nodes: &[Node]) -> Result<(), Outcome> {
    let Some(root) = nodes.last() else {
        return Err(Outcome::RootUnsafe);
    };
    if nodes.iter().any(|node| node.owner != ROOT_UID) {
        return Err(Outcome::RootUnsafe);
    }
    if root.mode & GROUP_OR_OTHER_WRITE != 0 {
        return Err(Outcome::RootUnsafe);
    }
    Ok(())
}

pub fn check_marker(marker: Option<&Marker>) -> Result<(), Outcome> {
    let Some(marker) = marker else {
        return Err(Outcome::RootUnmarked);
    };
    let trusted = marker.regular
        && marker.owner == ROOT_UID
        && marker.mode & GROUP_OR_OTHER_WRITE == 0
        && marker.content == MARKER_CONTENT;
    if trusted {
        Ok(())
    } else {
        Err(Outcome::RootUnsafe)
    }
}

pub fn ensure_own_folder(root: &impl LogRoot, caller: Caller) -> Outcome {
    let name = caller.folder_name();
    match root.inspect(&name) {
        Ok(Entry::Missing) => create_own_folder(root, &name, caller),
        Ok(entry) => settle_existing(root, &name, caller, entry),
        Err(_) => Outcome::Failed,
    }
}

fn settle_existing(root: &impl LogRoot, name: &str, caller: Caller, entry: Entry) -> Outcome {
    match entry {
        Entry::Directory { owner, .. } if owner == caller.uid => Outcome::Ready,
        Entry::Directory {
            owner: ROOT_UID, ..
        } => match root.hand_over(name, caller) {
            Ok(()) => Outcome::Reclaimed,
            Err(_) if handed_over_already(root, name, caller) => Outcome::Ready,
            Err(_) => Outcome::Failed,
        },
        Entry::Directory { .. } | Entry::Other => Outcome::Foreign,
        Entry::Missing => Outcome::Failed,
    }
}

fn create_own_folder(root: &impl LogRoot, name: &str, caller: Caller) -> Outcome {
    match root.create(name) {
        Ok(()) => hand_over_or_discard(root, name, caller),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => match root.inspect(name) {
            Ok(entry) => settle_existing(root, name, caller, entry),
            Err(_) => Outcome::Failed,
        },
        Err(_) => Outcome::Failed,
    }
}

fn handed_over_already(root: &impl LogRoot, name: &str, caller: Caller) -> bool {
    matches!(
        root.inspect(name),
        Ok(Entry::Directory { owner, mode })
            if owner == caller.uid && mode & PERMISSION_BITS == PRIVATE_MODE
    )
}

fn hand_over_or_discard(root: &impl LogRoot, name: &str, caller: Caller) -> Outcome {
    match root.hand_over(name, caller) {
        Ok(()) => Outcome::Created,
        Err(_) if handed_over_already(root, name, caller) => Outcome::Ready,
        Err(_) => {
            let _ = root.discard(name);
            Outcome::Failed
        }
    }
}

#[cfg(test)]
#[path = "decision_tests.rs"]
mod tests;
