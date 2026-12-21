use std::path::{Path, PathBuf};

use super::*;

#[derive(Debug, Default)]
pub(crate) struct Screened {
    pub protected: Option<(Category, PathBuf)>,
    pub policy: Vec<(Capability, String)>,
    pub unresolved: Option<Change>,
    pub read: Option<(Category, PathBuf)>,
    pub outside: bool,
}

fn unresolved_change(earlier: Option<Change>, change: Change) -> Option<Change> {
    match (earlier, change) {
        (Some(Change::Remove), _) | (_, Change::Remove) => Some(Change::Remove),
        (Some(found), _) => Some(found),
        (None, change) => Some(change),
    }
}

pub(crate) fn screen(env: &Environment, targets: &[(PathBuf, Change)]) -> Screened {
    let found: Vec<Found> = targets
        .iter()
        .map(|(path, change)| Found::Path(path.clone(), *change))
        .collect();
    screen_found(env, &found, "")
}

fn finding_of(
    env: &Environment,
    item: &Found,
    command: &str,
    screened: &mut Screened,
) -> Option<(Option<Finding>, PathBuf)> {
    let found = match item {
        Found::Path(path, change) => (classify(env, path, *change), path.clone()),
        Found::Link(path) => (classify_link(env, path), path.clone()),
        Found::Pattern(pattern, change, dotglob) => (
            classify_pattern(env, pattern, *change, *dotglob),
            PathBuf::from(pattern),
        ),
        Found::Persistence => (
            Some(Finding::Policy(Capability::PersistenceWrite)),
            PathBuf::from(command),
        ),
        Found::Named(category, path) => (Some(Finding::Protected(*category)), path.clone()),
        Found::Outside => {
            screened.outside = true;
            return None;
        }
        Found::NamedRead(category, path) => {
            screened.read.get_or_insert((*category, path.clone()));
            return None;
        }
        Found::Unresolved(change) => {
            screened.unresolved = unresolved_change(screened.unresolved, *change);
            return None;
        }
    };
    Some(found)
}

pub(crate) fn screen_found(env: &Environment, found: &[Found], command: &str) -> Screened {
    let mut screened = Screened::default();
    let mut seen: std::collections::HashSet<&Found> = std::collections::HashSet::new();
    for item in found {
        if !seen.insert(item) {
            continue;
        }
        let Some((finding, label)) = finding_of(env, item, command, &mut screened) else {
            continue;
        };
        match finding {
            Some(Finding::Protected(category)) => {
                screened.protected = Some((category, label));
                return screened;
            }
            Some(Finding::Policy(capability)) => {
                let text = label.to_string_lossy().replace('\\', "/");
                if !screened
                    .policy
                    .iter()
                    .any(|(seen, path)| *seen == capability && *path == text)
                {
                    screened.policy.push((capability, text));
                }
            }
            Some(Finding::Uncertain) => {
                screened.unresolved = unresolved_change(screened.unresolved, Change::Write);
            }
            None => {}
        }
    }
    screened
}

pub(crate) fn intent_targets(
    env: &Environment,
    base: &Path,
    intents: &[crate::shell_parser::Intent],
) -> Vec<(PathBuf, Change)> {
    use crate::shell_parser::Intent;
    intents
        .iter()
        .filter_map(|intent| match intent {
            Intent::Write { path } if !path.is_empty() => {
                Some((absolute(env, base, path), Change::Write))
            }
            Intent::Delete { path, .. } if !path.is_empty() => {
                Some((absolute(env, base, path), Change::Remove))
            }
            _ => None,
        })
        .collect()
}
