use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::capability::located::{Hop, Located, Mention, MentionKind, Reach, Spelled, Zone};
use crate::capability::{Analysis, Dialect};

use super::{
    Category, Change, Environment, classify_pattern, names_inside, names_place, paths, within,
};

mod expand;
mod named;
mod spots;
mod zones;

use zones::zone_conflict;

const MAX_CWDS: usize = 8;
const SAFE_VARIABLES: [&str; 7] = [
    "HOME",
    "USERPROFILE",
    "PWD",
    "TMP",
    "TEMP",
    "APPDATA",
    "LOCALAPPDATA",
];
const MAX_COMMAND: usize = 64 * 1024;
const MAX_TOUCHED: usize = 256;
const MAX_TOKENS: usize = 2048;
const MAX_GLOB_MATCHES: usize = 256;
const MAX_LISTED: usize = 2048;
const MAX_CODE: usize = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Found {
    Path(PathBuf, Change),
    Pattern(String, Change, bool),
    Link(PathBuf),
    Unresolved(Change),
    Persistence,
    Named(Category, PathBuf),
    NamedRead(Category, PathBuf),
    Outside,
}

struct Resolver<'a> {
    env: &'a Environment,
    start: PathBuf,
    touched: std::cell::Cell<usize>,
    listed: std::cell::Cell<usize>,
}

fn changes(analysis: &Analysis) -> Option<Change> {
    let capabilities = &analysis.capabilities;
    let deletes = capabilities.contains(&crate::capability::Capability::FileDelete);
    let writes = capabilities.contains(&crate::capability::Capability::FileWrite)
        || !analysis.locations.located.is_empty();
    if deletes {
        Some(Change::Remove)
    } else {
        writes.then_some(Change::Write)
    }
}

fn outside(command: &str, analysis: &Analysis) -> bool {
    analysis.locations.outside
        || analysis.locations.staged_launch
        || analysis.locations.unresolved
        || analysis.indeterminate
        || command.len() > MAX_COMMAND
}

fn unplaceable(analysis: &Analysis) -> bool {
    analysis.locations.hidden || analysis.locations.unresolved || analysis.indeterminate
}

fn untargeted(analysis: &Analysis) -> Option<Change> {
    let deletes = analysis.has_unresolved_target(crate::capability::Capability::FileDelete)
        && analysis.locations.located.is_empty();
    deletes.then_some(Change::Remove)
}

pub(crate) fn shell_found(
    env: &Environment,
    cwd: &Path,
    command: &str,
    dialect: Dialect,
    analysis: &Analysis,
) -> Vec<Found> {
    let resolver = Resolver {
        env,
        start: cwd.to_path_buf(),
        touched: std::cell::Cell::new(0),
        listed: std::cell::Cell::new(0),
    };
    let mut seen: HashSet<Found> = HashSet::new();
    let mut found = Vec::new();
    let beyond = outside(command, analysis);
    let resolved = resolved_targets(&resolver, command, analysis);
    let located_unresolved = resolved
        .iter()
        .any(|item| matches!(item, Found::Unresolved(_)));
    let located = resolved.into_iter();
    let unplaced = changes(analysis)
        .filter(|_| unplaceable(analysis))
        .or_else(|| untargeted(analysis));
    let flags = [
        analysis.locations.persistence.then_some(Found::Persistence),
        beyond.then_some(Found::Outside),
        unplaced.map(Found::Unresolved),
    ];
    for item in located.chain(flags.into_iter().flatten()) {
        if seen.insert(item.clone()) {
            found.push(item);
        }
    }
    let writing = analysis.locations.unresolved || located_unresolved || unplaced.is_some();
    found.extend(named_places(
        &resolver,
        (command, dialect),
        analysis,
        found.clone(),
        writing,
    ));
    found
}

fn named_places(
    resolver: &Resolver<'_>,
    call: (&str, Dialect),
    analysis: &Analysis,
    mut found: Vec<Found>,
    writing: bool,
) -> Vec<Found> {
    let (command, dialect) = call;
    let start = found.len();
    let code: usize = analysis.locations.code.iter().map(String::len).sum();
    if too_large(command) || code > MAX_CODE || analysis.locations.forced {
        found.push(Found::Unresolved(Change::Write));
    }
    let unsure = writing
        || found
            .iter()
            .any(|item| matches!(item, Found::Unresolved(_)));
    if unsure && writing {
        found.extend(scanned(resolver, command, dialect, writing, &[]));
    }
    found.extend(resolver.mentions_named(analysis, dialect));
    found.extend(zone_conflict(resolver, analysis));
    found.extend(resolver.code_named(analysis, dialect));
    found.extend(resolver.transport_named(analysis, dialect));
    found.extend(resolver.opaque_named(analysis, dialect));
    found.split_off(start)
}

fn resolved_targets(resolver: &Resolver<'_>, command: &str, analysis: &Analysis) -> Vec<Found> {
    analysis
        .locations
        .located
        .iter()
        .filter(|_| command.len() <= MAX_COMMAND)
        .flat_map(|located| resolver.resolve(located))
        .collect()
}

fn too_large(command: &str) -> bool {
    command.len() > MAX_COMMAND || command.split_whitespace().nth(MAX_TOKENS).is_some()
}

fn scanned(
    resolver: &Resolver<'_>,
    command: &str,
    dialect: Dialect,
    writing: bool,
    quiet: &[String],
) -> Option<Found> {
    let (category, path) = resolver.names_protected(command, dialect, quiet)?;
    Some(if writing {
        Found::Named(category, path)
    } else {
        Found::NamedRead(category, path)
    })
}

#[cfg(test)]
mod tests;
