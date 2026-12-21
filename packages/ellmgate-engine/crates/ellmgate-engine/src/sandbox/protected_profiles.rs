use crate::protected_locations::{SandboxEntry, covers};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Exists {
    Dir,
    File,
    Missing,
}

pub(crate) fn on_disk(path: &str) -> Exists {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => Exists::Dir,
        Ok(_) => Exists::File,
        Err(_) => Exists::Missing,
    }
}

fn covering<'a>(writable: &'a [String], path: &str) -> Option<&'a str> {
    writable
        .iter()
        .filter(|root| covers(root, path))
        .max_by_key(|root| root.len())
        .map(String::as_str)
}

fn covered_existing<'a>(
    entries: &'a [SandboxEntry],
    writable: &'a [String],
    exists: &'a dyn Fn(&str) -> Exists,
) -> impl Iterator<Item = &'a SandboxEntry> {
    entries
        .iter()
        .filter(move |entry| covering(writable, &entry.path).is_some())
        .filter(move |entry| exists(&entry.path) != Exists::Missing)
}

pub(crate) fn bwrap(
    entries: &[SandboxEntry],
    writable: &[String],
    exists: &dyn Fn(&str) -> Exists,
) -> Result<Vec<Vec<String>>, String> {
    Ok(covered_existing(entries, writable, exists)
        .map(|entry| {
            vec![
                String::from("--ro-bind"),
                entry.path.clone(),
                entry.path.clone(),
            ]
        })
        .collect())
}

pub(crate) fn firejail(
    entries: &[SandboxEntry],
    writable: &[String],
    exists: &dyn Fn(&str) -> Exists,
) -> Result<Vec<String>, String> {
    Ok(covered_existing(entries, writable, exists)
        .map(|entry| format!("--read-only={}", entry.path))
        .collect())
}

fn ancestors(path: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut current = path.trim_end_matches('/');
    while let Some(at) = current.rfind('/') {
        current = &current[..at];
        if current.is_empty() {
            break;
        }
        found.push(current.to_string());
    }
    found
}

fn deny_line(entry: &SandboxEntry) -> String {
    let path = &entry.path;
    if entry.system && path == "/usr" {
        String::from(
            "(deny file-write* (require-all (subpath \"/usr\") (require-not (subpath \"/usr/local\"))))",
        )
    } else if entry.file {
        format!("(deny file-write* (literal \"{path}\"))")
    } else {
        format!("(deny file-write* (subpath \"{path}\"))")
    }
}

pub(crate) fn seatbelt(
    entries: &[SandboxEntry],
    safe: &dyn Fn(&str) -> bool,
) -> Result<Vec<String>, String> {
    let mut lines: Vec<String> = Vec::new();
    let mut push = |line: String| {
        if !lines.contains(&line) {
            lines.push(line);
        }
    };
    for entry in entries.iter().filter(|entry| safe(&entry.path)) {
        push(deny_line(entry));
        if !entry.system {
            for parent in ancestors(&entry.path)
                .into_iter()
                .filter(|parent| safe(parent))
            {
                push(format!("(deny file-write* (literal \"{parent}\"))"));
            }
        }
    }
    Ok(lines)
}
