use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, Metadata};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use super::languages::{self, Tag};

const MAX_SOURCE_BYTES: u64 = 256 * 1024;
const MAX_ENTRIES: usize = 100_000;
const MAX_TAGS: usize = 300_000;
const MAX_RESULTS: usize = 20;
const MAX_RELATED_PATH_CHECKS: usize = 80;
const MAX_RESULT_BYTES: usize = 3 * 1024;
const INDEX_TIME_LIMIT: Duration = Duration::from_secs(60);

struct FileEntry {
    digest: Option<[u8; 32]>,
    tags: Vec<Tag>,
    parsed: bool,
}

#[derive(Default)]
pub(super) struct Inventory {
    files: BTreeMap<String, FileEntry>,
    directories: Vec<String>,
}

#[derive(Serialize)]
struct Hit<'a> {
    path: &'a str,
    kind: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<usize>,
}

#[derive(Serialize)]
struct Lookup<'a> {
    matches: Vec<Hit<'a>>,
    partial_index: bool,
    truncated: bool,
}

fn path_text(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    if text.len() > 512 || text.chars().any(char::is_control) {
        return None;
    }
    Some(if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.to_owned()
    })
}

fn file_entry(path: &Path, metadata: &Metadata, old: Option<&FileEntry>) -> FileEntry {
    let has_grammar = languages::supports(path);
    let bytes = (has_grammar && metadata.len() <= MAX_SOURCE_BYTES)
        .then(|| crate::tools::path_guard::read_file_bounded(path, MAX_SOURCE_BYTES).ok())
        .flatten();
    let digest = bytes.as_deref().map(|bytes| Sha256::digest(bytes).into());
    if let Some(entry) = old.filter(|entry| digest.is_some() && entry.digest == digest) {
        return FileEntry {
            digest,
            tags: entry.tags.clone(),
            parsed: entry.parsed,
        };
    }
    let tags = bytes
        .as_deref()
        .and_then(|bytes| languages::extract(path, bytes));
    FileEntry {
        digest,
        parsed: tags.is_some() || !has_grammar,
        tags: tags.unwrap_or_default(),
    }
}

fn local_ignores(directory: &Path) -> anyhow::Result<Gitignore> {
    let mut builder = GitignoreBuilder::new(directory);
    let mut rule_count = 0;
    for name in [".gitignore", ".ignore", ".rgignore"] {
        let path = directory.join(name);
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Ok(metadata) if metadata.is_file() => {}
            _ => anyhow::bail!("A repository ignore file is unavailable or is not a regular file"),
        }
        let bytes = crate::tools::path_guard::read_file_bounded(&path, 64 * 1024)?;
        let text = std::str::from_utf8(&bytes)?;
        for line in text.lines() {
            rule_count += 1;
            anyhow::ensure!(
                rule_count <= 512,
                "Repository ignore rules exceed the local limit"
            );
            builder.add_line(None, line)?;
        }
    }
    Ok(builder.build()?)
}

pub(super) fn visible_now(root: &Path, relative: &Path, cancelled: &CancellationToken) -> bool {
    let mut path = root.to_path_buf();
    let mut scopes = Vec::new();
    for component in relative.components() {
        if cancelled.is_cancelled() {
            return false;
        }
        let Ok(rules) = local_ignores(&path) else {
            return false;
        };
        scopes.push(rules);
        path.push(component.as_os_str());
        if is_ignored(scopes.iter().rev(), &path, path.is_dir()) {
            return false;
        }
    }
    true
}

fn is_ignored<'a>(scopes: impl Iterator<Item = &'a Gitignore>, path: &Path, is_dir: bool) -> bool {
    scopes
        .map(|rules| rules.matched(path, is_dir))
        .find(|matched| !matched.is_none())
        .is_some_and(|matched| matched.is_ignore())
}

pub(super) fn build(
    root: &Path,
    previous: Option<&Inventory>,
    cancelled: &CancellationToken,
) -> anyhow::Result<Inventory> {
    fs::read_dir(root).map_err(|_| anyhow::anyhow!("The repository folder could not be read"))?;
    let mut walk = walkdir::WalkDir::new(root)
        .follow_links(false)
        .follow_root_links(false)
        .max_open(16)
        .into_iter();
    let mut inventory = Inventory::default();
    let mut ignored_scopes: Vec<(usize, Gitignore)> = Vec::new();
    let mut tags = 0usize;
    let mut visited = 0usize;
    let deadline = Instant::now() + INDEX_TIME_LIMIT;
    while let Some(entry) = walk.next() {
        anyhow::ensure!(!cancelled.is_cancelled(), "Repository indexing cancelled");
        anyhow::ensure!(Instant::now() < deadline, "Repository indexing timed out");
        visited += 1;
        anyhow::ensure!(
            visited <= MAX_ENTRIES,
            "Repository indexing exceeded its file limit"
        );
        let Ok(entry) = entry else {
            continue;
        };
        let path = entry.path();
        let is_dir = entry.file_type().is_dir();
        let depth = entry.depth();
        while ignored_scopes
            .last()
            .is_some_and(|(ancestor, _)| *ancestor >= depth)
        {
            ignored_scopes.pop();
        }
        let ignored = is_ignored(
            ignored_scopes.iter().rev().map(|(_, rules)| rules),
            path,
            is_dir,
        );
        if super::detection::source_control_entry(entry.file_name()) || ignored {
            if is_dir {
                walk.skip_current_dir();
            }
            continue;
        }
        if entry.file_type().is_symlink()
            || !dunce::canonicalize(path).is_ok_and(|resolved| resolved == path)
        {
            if is_dir {
                walk.skip_current_dir();
            }
            continue;
        }
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let Some(display) = path_text(relative) else {
            if is_dir {
                walk.skip_current_dir();
            }
            continue;
        };
        if is_dir {
            match local_ignores(path) {
                Ok(scope) => ignored_scopes.push((depth, scope)),
                Err(_) if depth == 0 => {
                    anyhow::bail!("Workspace ignore files could not be applied")
                }
                Err(_) => {
                    walk.skip_current_dir();
                    continue;
                }
            }
            if depth != 0 {
                inventory.directories.push(display);
            }
        } else if entry.file_type().is_file() {
            let Ok(metadata) = fs::symlink_metadata(path) else {
                continue;
            };
            let old = previous.and_then(|index| index.files.get(&display));
            let mut entry = file_entry(path, &metadata, old);
            if entry.tags.len() > MAX_TAGS.saturating_sub(tags) {
                entry.digest = None;
                entry.tags.clear();
                entry.parsed = false;
            }
            tags += entry.tags.len();
            inventory.files.insert(display, entry);
        }
    }
    inventory.directories.sort_unstable();
    Ok(inventory)
}

fn rank(value: &str, query: &str, words: &[&str]) -> usize {
    let lower = value.to_lowercase();
    if lower == query {
        return 100;
    }
    if lower.contains(query) {
        return 65;
    }
    words.iter().filter(|word| lower.contains(**word)).count()
}

fn path_in_folder(path: &str, folder: &Path) -> bool {
    Path::new(path).starts_with(folder)
}

pub(super) fn valid_folder(folder: &Path) -> bool {
    folder
        .components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
}

impl Inventory {
    fn relative_import(
        &self,
        from: &str,
        import: &str,
        mut visible: impl FnMut(&str) -> bool,
    ) -> Option<&str> {
        if !(import.starts_with("./") || import.starts_with("../")) {
            return None;
        }
        let mut path = PathBuf::from(Path::new(from).parent()?);
        for component in Path::new(import).components() {
            match component {
                Component::CurDir => {}
                Component::Normal(name) => path.push(name),
                Component::ParentDir if path.pop() => {}
                _ => return None,
            }
        }
        let display = path_text(&path)?;
        if let Some((path, _)) = self.files.get_key_value(&display)
            && visible(path)
        {
            return Some(path);
        }
        let mut matches = [
            ".ts",
            ".tsx",
            ".js",
            ".jsx",
            ".mjs",
            ".cjs",
            "/index.ts",
            "/index.tsx",
            "/index.js",
            "/index.jsx",
        ]
        .into_iter()
        .filter_map(|suffix| {
            self.files
                .get_key_value(&format!("{display}{suffix}"))
                .map(|(path, _)| path.as_str())
        })
        .filter(|path| visible(path));
        let resolved = matches.next()?;
        matches.next().is_none().then_some(resolved)
    }

    pub(super) fn lookup(
        &self,
        query: &str,
        folder: &Path,
        cancelled: &CancellationToken,
        allowed: impl Fn(&str, bool) -> bool,
    ) -> anyhow::Result<String> {
        let deadline = Instant::now() + INDEX_TIME_LIMIT;
        let check_budget = || {
            anyhow::ensure!(!cancelled.is_cancelled(), "Repository lookup cancelled");
            anyhow::ensure!(Instant::now() < deadline, "Repository lookup timed out");
            Ok::<_, anyhow::Error>(())
        };
        let lowered = query.to_lowercase();
        let words = if lowered.contains(char::is_whitespace) {
            lowered
                .split(|ch: char| !ch.is_alphanumeric() && ch != '_')
                .filter(|word| word.chars().count() > 2)
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        let mut candidates = Vec::with_capacity(MAX_RESULTS + 1);
        let mut truncated = false;
        let mut add = |score: usize, hit| {
            if score == 0 {
                return;
            }
            let position = candidates.partition_point(|(previous, _)| *previous >= score);
            if position < MAX_RESULTS {
                candidates.insert(position, (score, hit));
                if candidates.len() > MAX_RESULTS {
                    candidates.pop();
                    truncated = true;
                }
            } else {
                truncated = true;
            }
        };
        for dir in &self.directories {
            check_budget()?;
            let score = rank(dir, &lowered, &words);
            if score > 0 && path_in_folder(dir, folder) && allowed(dir, false) {
                add(
                    score,
                    Hit {
                        path: dir,
                        kind: "directory",
                        name: None,
                        line: None,
                    },
                );
            }
        }
        for (path, entry) in &self.files {
            check_budget()?;
            if !path_in_folder(path, folder) {
                continue;
            }
            let path_rank = rank(path, &lowered, &words);
            let tag_scores = entry
                .tags
                .iter()
                .map(|tag| (rank(&tag.name, &lowered, &words), tag));
            if path_rank == 0 && !tag_scores.clone().any(|(score, _)| score > 0) {
                continue;
            }
            if !allowed(path, false) {
                continue;
            }
            add(
                path_rank,
                Hit {
                    path,
                    kind: "file",
                    name: None,
                    line: None,
                },
            );
            for (score, tag) in tag_scores {
                add(
                    if score > 0 { score + 10 } else { 0 },
                    Hit {
                        path,
                        kind: tag.kind,
                        name: Some(&tag.name),
                        line: Some(tag.line),
                    },
                );
            }
        }
        let mut result = Lookup {
            matches: candidates
                .into_iter()
                .map(|(_, hit)| hit)
                .filter(|hit| allowed(hit.path, true))
                .collect(),
            partial_index: false,
            truncated,
        };
        if result.matches.len() < MAX_RESULTS {
            let initial_paths: BTreeSet<&str> = result.matches.iter().map(|hit| hit.path).collect();
            let mut seen = initial_paths.clone();
            let mut checks = 0;
            'sources: for from in initial_paths {
                let Some(file) = self.files.get(from) else {
                    continue;
                };
                for tag in file.tags.iter().filter(|tag| tag.kind == "import") {
                    check_budget()?;
                    let mut exhausted = false;
                    let path = self.relative_import(from, &tag.name, |path| {
                        if !path_in_folder(path, folder) || !allowed(path, false) {
                            return false;
                        }
                        if checks == MAX_RELATED_PATH_CHECKS {
                            exhausted = true;
                            return false;
                        }
                        checks += 1;
                        allowed(path, true)
                    });
                    if exhausted {
                        result.truncated = true;
                        break 'sources;
                    }
                    if let Some(path) = path
                        && seen.insert(path)
                    {
                        if result.matches.len() == MAX_RESULTS {
                            result.truncated = true;
                            break 'sources;
                        }
                        result.matches.push(Hit {
                            path,
                            kind: "related_import",
                            name: Some(&tag.name),
                            line: None,
                        });
                    }
                }
            }
        }
        check_budget()?;
        loop {
            result.partial_index = result
                .matches
                .iter()
                .any(|hit| self.files.get(hit.path).is_some_and(|entry| !entry.parsed));
            let encoded = serde_json::to_string(&result)?;
            if encoded.len() <= MAX_RESULT_BYTES {
                return Ok(encoded);
            }
            result.matches.pop();
            result.truncated = true;
        }
    }
}
