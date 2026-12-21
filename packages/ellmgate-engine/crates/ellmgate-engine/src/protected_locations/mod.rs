use std::path::Path;

use crate::capability::Capability;

mod classify;
mod environment;
mod identity;
mod installed;
mod paths;
mod places;
mod sandbox;
mod screen;
mod session;
mod targets;

pub(crate) use places::{HOME_CREDENTIAL_FILES, HOME_CREDENTIAL_TREES};

use classify::{classify, classify_link, classify_pattern, names_inside, names_place, within};
pub(crate) use environment::Environment;
pub(crate) use paths::remote;
use paths::{absolute, canonical};
pub(crate) use sandbox::{covered_by, covers, sandbox_entries, sandbox_paths, sandbox_paths_with};
pub(crate) use screen::{Screened, intent_targets, screen, screen_found};
pub(crate) use session::{begin_turn, for_session};
pub(crate) use targets::{Found, shell_found};

pub(crate) const PERMISSION: &str = "protected_location";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Change {
    Write,
    Remove,
    Fill,
}

impl Change {
    fn reaches_inside(self) -> bool {
        matches!(self, Self::Remove | Self::Fill)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Category {
    Ellmgate,
    System,
    Credentials,
}

impl Category {
    pub(crate) fn describe(self) -> &'static str {
        match self {
            Self::Ellmgate => "an Ellmgate folder",
            Self::System => "an operating system folder",
            Self::Credentials => "a credential or identity store",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Finding {
    Protected(Category),
    Policy(Capability),
    Uncertain,
}

#[derive(Clone, Debug)]
pub(crate) enum Place {
    Tree(String),
    File(String),
    Profile(String),
    Segment(&'static str),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SandboxEntry {
    pub path: String,
    pub file: bool,
    pub system: bool,
}

pub(crate) fn message(category: Category, path: &Path) -> String {
    format!(
        "{} is a protected location ({}). An agent cannot change it, and no approval or policy can allow it.",
        path.display(),
        category.describe()
    )
}

pub(crate) fn denial(
    directory: &str,
    session_id: &str,
    category: Category,
    path: &Path,
) -> crate::permission::Denial {
    crate::delegation::audit_refusal(directory, session_id, PERMISSION, &message(category, path));
    crate::permission::Denial {
        source: crate::permission::DenialSource::BuiltIn,
        permission: String::from(PERMISSION),
        pattern: message(category, path),
    }
}

#[cfg(test)]
#[path = "places_tests.rs"]
mod tests;
