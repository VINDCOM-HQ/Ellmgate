use std::path::PathBuf;

use super::session::private_folders;
use super::{Category, Environment, Place, SandboxEntry};

impl Environment {
    pub(crate) fn sandbox_entries(&self, with_system: bool) -> Vec<SandboxEntry> {
        let mut entries: Vec<SandboxEntry> = Vec::new();
        for (entry, category) in &self.sandbox {
            let wanted = with_system || *category != Category::System;
            if wanted && !entries.iter().any(|seen| seen.path == entry.path) {
                entries.push(entry.clone());
            }
        }
        entries
    }
}

pub(super) fn sandbox_list(raw: &[(Place, Category)]) -> Vec<(SandboxEntry, Category)> {
    raw.iter()
        .filter_map(|(place, category)| match place {
            Place::Tree(path) => Some((path.clone(), false, *category)),
            Place::File(path) => Some((path.clone(), true, *category)),
            Place::Profile(_) | Place::Segment(_) => None,
        })
        .map(|(path, file, category)| {
            let system = category == Category::System;
            (SandboxEntry { path, file, system }, category)
        })
        .collect()
}

pub(crate) fn sandbox_entries(
    os: &'static str,
    home: &str,
    with_system: bool,
) -> Vec<SandboxEntry> {
    Environment::new(
        os,
        PathBuf::from(home),
        std::env::vars().collect(),
        private_folders(),
        PathBuf::new(),
    )
    .sandbox_entries(with_system)
}

pub(crate) fn sandbox_paths(os: &'static str, home: &str) -> Vec<String> {
    sandbox_paths_with(os, home, true)
}

pub(crate) fn sandbox_paths_with(os: &'static str, home: &str, with_system: bool) -> Vec<String> {
    sandbox_entries(os, home, with_system)
        .into_iter()
        .map(|entry| entry.path)
        .collect()
}

pub(crate) fn covers(root: &str, path: &str) -> bool {
    let root = root.trim_end_matches('/');
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

pub(crate) fn covered_by(paths: &[String], writable: &[String]) -> Vec<String> {
    paths
        .iter()
        .filter(|path| writable.iter().any(|root| covers(root, path)))
        .cloned()
        .collect()
}
