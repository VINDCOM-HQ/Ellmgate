use std::path::Path;
use std::time::{Duration, Instant, UNIX_EPOCH};

const GIT_DIRECTORY_EXCLUDE: &str = "!.git/*";
const MAX_LISTED_FILES: usize = 100_000;
const LISTING_DEADLINE: Duration = Duration::from_secs(20);

pub fn files(cwd: &str, globs: &[String]) -> Vec<String> {
    walk_files(cwd, globs, MAX_LISTED_FILES, LISTING_DEADLINE)
}

fn walk_overrides(
    root: &Path,
    globs: &[String],
    exclude_git: bool,
) -> Option<ignore::overrides::Override> {
    let mut builder = ignore::overrides::OverrideBuilder::new(root);
    if exclude_git {
        builder.add(GIT_DIRECTORY_EXCLUDE).ok()?;
    }
    for glob in globs {
        builder.add(glob).ok()?;
    }
    builder.build().ok()
}

pub(super) fn walker(root: &Path, globs: &[String], exclude_git: bool) -> Option<ignore::Walk> {
    let overrides = walk_overrides(root, globs, exclude_git)?;
    Some(
        ignore::WalkBuilder::new(root)
            .hidden(false)
            .add_custom_ignore_filename(".rgignore")
            .overrides(overrides)
            .build(),
    )
}

fn walk_files(cwd: &str, globs: &[String], limit: usize, deadline: Duration) -> Vec<String> {
    let root = Path::new(cwd);
    let Some(walk) = walker(root, globs, true) else {
        return Vec::new();
    };
    let stop_at = Instant::now() + deadline;
    walk.take_while(|_| Instant::now() < stop_at)
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            entry
                .path()
                .strip_prefix(root)
                .ok()
                .map(|relative| relative.to_string_lossy().into_owned())
        })
        .filter(|relative| !relative.is_empty())
        .take(limit)
        .collect()
}

pub fn mtime_ms(path: &Path) -> u128 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "file_walk_tests.rs"]
mod tests;
