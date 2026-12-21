use std::path::Path;

use crate::capability::Capability;

use super::installed::SHARED_SYSTEM_FOLDERS;
use super::{Category, Change, Environment, Finding, Place, paths};

pub(super) fn within(target: &str, place: &str) -> bool {
    target == place
        || target
            .strip_prefix(place)
            .is_some_and(|rest| rest.starts_with('/') || place.ends_with('/'))
}

fn place_matches(place: &Place, target: &str) -> bool {
    match place {
        Place::Tree(path) => within(target, path),
        Place::File(path) => target == path,
        Place::Profile(folder) => target
            .strip_prefix(folder.as_str())
            .and_then(|rest| rest.strip_prefix('/'))
            .is_some_and(|name| !name.contains('/') && name.ends_with("profile.ps1")),
        Place::Segment(segment) => {
            target.contains(&format!("/{segment}/")) || target.ends_with(&format!("/{segment}"))
        }
    }
}

fn place_inside(place: &Place, target: &str) -> bool {
    match place {
        Place::Tree(path) | Place::File(path) | Place::Profile(path) => {
            path != target && within(path, target)
        }
        Place::Segment(_) => false,
    }
}

fn is_root(target: &str) -> bool {
    target == "/"
        || (target.len() == 3 && target.ends_with(":/"))
        || target
            .strip_prefix("//")
            .is_some_and(|share| share.split('/').filter(|part| !part.is_empty()).count() <= 2)
}

fn pattern_hits(place: &Place, pattern: &[&str], change: Change, dotglob: bool) -> bool {
    let (path, exact) = match place {
        Place::Tree(path) => (path, false),
        Place::File(path) => (path, true),
        Place::Profile(folder) => {
            let parts = paths::components(folder);
            let (within, _) = paths::pattern_reaches(pattern, &parts, dotglob);
            return within && pattern.len() == parts.len() + 1;
        }
        Place::Segment(segment) => {
            let parts = paths::components(segment);
            return pattern.windows(parts.len()).any(|window| {
                window
                    .iter()
                    .zip(&parts)
                    .all(|(glob, name)| paths::component_matches(glob, name, dotglob))
            });
        }
    };
    let parts = paths::components(path);
    let (reaches, ancestor) = paths::pattern_reaches(pattern, &parts, dotglob);
    let lands = if exact {
        reaches && pattern.len() == parts.len()
    } else {
        reaches
    };
    lands || (change.reaches_inside() && ancestor)
}

const EVERYTHING: [&str; 4] = ["*", "**", ".*", "*.*"];

fn empties_a_root(env: &Environment, parts: &[&str], dotglob: bool) -> bool {
    if parts.len() <= 1 {
        return true;
    }
    let roots = [env.key(&env.home), env.key(&env.workspace)];
    roots.iter().any(|root| {
        let root_parts = paths::components(root);
        let (reaches, ancestor) = paths::pattern_reaches(parts, &root_parts, dotglob);
        let itself = reaches && parts.len() == root_parts.len();
        let emptied = reaches
            && parts.len() == root_parts.len() + 1
            && parts.last().is_some_and(|last| EVERYTHING.contains(last));
        ancestor || itself || emptied
    })
}

pub(crate) fn classify_pattern(
    env: &Environment,
    pattern: &str,
    change: Change,
    dotglob: bool,
) -> Option<Finding> {
    let key = env.fold(pattern.replace('\\', "/"));
    let parts = paths::components(&key);
    for (place, category) in &env.protected {
        if *category == Category::System && env.excepted(&key) {
            continue;
        }
        if pattern_hits(place, &parts, change, dotglob) {
            return Some(Finding::Protected(*category));
        }
    }
    if env
        .persistence
        .iter()
        .any(|place| pattern_hits(place, &parts, Change::Write, dotglob))
    {
        return Some(Finding::Policy(Capability::PersistenceWrite));
    }
    if change == Change::Remove && empties_a_root(env, &parts, dotglob) {
        return Some(Finding::Policy(Capability::RootDelete));
    }
    None
}

pub(crate) fn classify(env: &Environment, target: &Path, change: Change) -> Option<Finding> {
    let key = env.key(target);
    if env.device_sink(&key) {
        return None;
    }
    let excepted = env.excepted(&key);
    for (place, category) in &env.protected {
        if *category == Category::System && excepted {
            continue;
        }
        if place_matches(place, &key) || (change.reaches_inside() && place_inside(place, &key)) {
            return Some(Finding::Protected(*category));
        }
    }
    if change != Change::Remove {
        match env.same_file_as_protected(target) {
            super::identity::Verdict::Protected(category) => {
                return Some(Finding::Protected(category));
            }
            super::identity::Verdict::Uncertain => return Some(Finding::Uncertain),
            super::identity::Verdict::Clear => {}
        }
    }
    if env
        .persistence
        .iter()
        .any(|place| place_matches(place, &key))
    {
        return Some(Finding::Policy(Capability::PersistenceWrite));
    }
    if change == Change::Remove {
        let roots = [env.key(&env.home), env.key(&env.workspace)];
        let removes_root = is_root(&key)
            || roots.iter().any(|root| within(root, &key))
            || env
                .persistence
                .iter()
                .any(|place| place_inside(place, &key));
        if removes_root {
            return Some(Finding::Policy(Capability::RootDelete));
        }
    }
    None
}

fn parent_of(place: &str) -> &str {
    place.rsplit_once('/').map_or(place, |(parent, _)| parent)
}

fn flatten_braces(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for character in text.chars() {
        match character {
            '{' => {
                if depth == 0 {
                    out.push('*');
                }
                depth += 1;
            }
            '}' => depth = depth.saturating_sub(1),
            other if depth == 0 => out.push(other),
            _ => {}
        }
    }
    out
}

fn shared_parent(spot: &str) -> bool {
    let parent = parent_of(spot);
    let name = parent
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    SHARED_SYSTEM_FOLDERS
        .iter()
        .any(|folder| parent.ends_with(folder))
        || matches!(name.as_str(), "bin" | "sbin")
}

pub(crate) fn names_inside(env: &Environment, path: &Path) -> Option<Category> {
    let key = flatten_braces(&env.key(path));
    env.protected
        .iter()
        .filter(|(_, category)| *category != Category::System)
        .find(|(place, _)| match place {
            Place::Tree(spot) | Place::File(spot) => within(&key, spot),
            Place::Profile(_) | Place::Segment(_) => false,
        })
        .map(|(_, category)| *category)
}

pub(crate) fn names_place(env: &Environment, path: &Path, globbed: bool) -> Option<Category> {
    let key = flatten_braces(&env.key(path));
    let home = env.key(&env.home);
    let parts = paths::components(&key);
    env.protected
        .iter()
        .filter(|(_, category)| *category != Category::System)
        .find(|(place, _)| match place {
            Place::Tree(spot) | Place::File(spot) if globbed => {
                let spot_parts = paths::components(spot);
                let (reaches, ancestor) = paths::pattern_reaches(&parts, &spot_parts, true);
                reaches || (ancestor && parts.len() + 1 >= spot_parts.len())
            }
            Place::Tree(spot) | Place::File(spot) => {
                within(&key, spot)
                    || (key == parent_of(spot) && !shared_parent(spot))
                    || (key == home && within(spot, &home))
            }
            Place::Profile(_) | Place::Segment(_) => false,
        })
        .map(|(_, category)| *category)
}

pub(crate) fn classify_link(env: &Environment, target: &Path) -> Option<Finding> {
    let key = env.key(target);
    env.protected
        .iter()
        .filter(|(_, category)| *category != Category::System)
        .find(|(place, _)| place_matches(place, &key) || place_inside(place, &key))
        .map(|(_, category)| Finding::Protected(*category))
        .or_else(|| {
            env.persistence
                .iter()
                .any(|place| place_matches(place, &key))
                .then_some(Finding::Policy(Capability::PersistenceWrite))
        })
}
