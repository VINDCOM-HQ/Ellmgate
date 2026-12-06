use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;

fn watched() -> &'static Mutex<HashSet<String>> {
    static WATCHED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    WATCHED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn watchers() -> &'static Mutex<Vec<RecommendedWatcher>> {
    static WATCHERS: OnceLock<Mutex<Vec<RecommendedWatcher>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Mutex::new(Vec::new()))
}

fn is_ignored(path: &str) -> bool {
    const NEEDLES: [&str; 6] = [
        "/.git/",
        "/node_modules/",
        "/target/",
        "/.svelte-kit/",
        "/dist/",
        "/.next/",
    ];
    NEEDLES.iter().any(|needle| path.contains(needle))
}

fn kind_label(kind: &EventKind) -> Option<&'static str> {
    match kind {
        EventKind::Create(_) => Some("add"),
        EventKind::Modify(_) => Some("change"),
        EventKind::Remove(_) => Some("unlink"),
        _ => None,
    }
}

pub fn ensure(directory: &str, worktree: &str) {
    if directory.is_empty() || worktree.is_empty() {
        return;
    }
    if let Ok(mut guard) = watched().lock() {
        if guard.contains(directory) {
            return;
        }
        guard.insert(directory.to_string());
    }

    let publish_directory = directory.to_string();
    let handler = move |result: notify::Result<Event>| {
        let Ok(event) = result else {
            return;
        };
        let Some(label) = kind_label(&event.kind) else {
            return;
        };
        for path in event.paths {
            let Some(path_str) = path.to_str() else {
                continue;
            };
            if is_ignored(path_str) {
                continue;
            }
            crate::event_hub::publish(
                &publish_directory,
                crate::event_kind::EventKind::WorkspaceFileChanged,
                json!({ "file": path_str, "event": label }),
            );
        }
    };

    let Ok(mut watcher) = notify::recommended_watcher(handler) else {
        return;
    };
    if watcher
        .watch(Path::new(worktree), RecursiveMode::Recursive)
        .is_err()
    {
        return;
    }
    if let Ok(mut guard) = watchers().lock() {
        guard.push(watcher);
    }
}
