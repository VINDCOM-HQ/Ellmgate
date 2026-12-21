use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

const MAX_INCLUDE_DEPTH: usize = 10;
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_CACHED: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AliasLookup {
    Found(String),
    Missing,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ConfigLookup {
    pub alias: AliasLookup,
    pub risky: Vec<(String, String)>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct AliasContext {
    pub shell_directory: Option<String>,
    pub directory: Option<String>,
    pub home: Option<String>,
    pub xdg: Option<String>,
    pub global: Option<String>,
    pub system: Option<String>,
    pub no_system: bool,
}

#[derive(Clone)]
struct Entry {
    section: String,
    subsection: Option<String>,
    key: String,
    value: String,
}

#[derive(Clone)]
enum Parsed {
    Entries(Vec<Entry>),
    Missing,
    Refused,
}

type Cached = HashMap<PathBuf, (Option<SystemTime>, Parsed)>;

static CACHE: OnceLock<Mutex<Cached>> = OnceLock::new();
static SYSTEM: OnceLock<Vec<PathBuf>> = OnceLock::new();

fn header(line: &str) -> Option<(String, Option<String>)> {
    let inner = line.strip_prefix('[')?.split(']').next()?.trim();
    if let Some((name, rest)) = inner.split_once(char::is_whitespace) {
        return Some((
            name.to_lowercase(),
            Some(rest.trim().trim_matches('"').to_string()),
        ));
    }
    Some(match inner.split_once('.') {
        Some((name, sub)) => (name.to_lowercase(), Some(sub.to_string())),
        None => (inner.to_lowercase(), None),
    })
}

fn without_comment(value: &str) -> String {
    let mut quoted = false;
    let mut kept = String::new();
    for character in value.chars() {
        match character {
            '"' => quoted = !quoted,
            ';' | '#' if !quoted => break,
            _ => {}
        }
        kept.push(character);
    }
    kept.trim().trim_matches('"').to_string()
}

fn parse(text: &str) -> Vec<Entry> {
    let mut entries = Vec::new();
    let mut section = String::new();
    let mut subsection = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        if line.starts_with('[') {
            if let Some((name, sub)) = header(line) {
                section = name;
                subsection = sub;
            }
            continue;
        }
        let (key, value) = line.split_once('=').unwrap_or((line, "true"));
        entries.push(Entry {
            section: section.clone(),
            subsection: subsection.clone(),
            key: key.trim().to_lowercase(),
            value: without_comment(value),
        });
    }
    entries
}

fn read(file: &Path) -> Parsed {
    match crate::capability::repo_config::bounded_text(file, MAX_CONFIG_BYTES) {
        crate::capability::repo_config::Bounded::Text(text) => Parsed::Entries(parse(&text)),
        crate::capability::repo_config::Bounded::Missing => Parsed::Missing,
        crate::capability::repo_config::Bounded::Refused => Parsed::Refused,
    }
}

fn cache() -> std::sync::MutexGuard<'static, Cached> {
    CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn parsed(file: &Path) -> Parsed {
    let stamp = std::fs::metadata(file)
        .and_then(|metadata| metadata.modified())
        .ok();
    let known = cache()
        .get(file)
        .filter(|(seen, _)| *seen == stamp)
        .map(|(_, parsed)| parsed.clone());
    if let Some(parsed) = known {
        return parsed;
    }
    let fresh = read(file);
    let mut cache = cache();
    if cache.len() >= MAX_CACHED {
        cache.clear();
    }
    cache.insert(file.to_path_buf(), (stamp, fresh.clone()));
    fresh
}

fn glob(pattern: &[char], text: &[char]) -> bool {
    match (pattern.first(), text.first()) {
        (None, None) => true,
        (Some('*'), _) if pattern.get(1) == Some(&'*') => {
            (0..=text.len()).any(|skip| glob(&pattern[2..], &text[skip..]))
        }
        (Some('*'), _) => (0..=text.len())
            .take_while(|skip| *skip == 0 || text[skip - 1] != '/')
            .any(|skip| glob(&pattern[1..], &text[skip..])),
        (Some('?'), Some(c)) if *c != '/' => glob(&pattern[1..], &text[1..]),
        (Some(p), Some(c)) if p == c => glob(&pattern[1..], &text[1..]),
        _ => false,
    }
}

fn matches(pattern: &str, text: &str, fold: bool) -> bool {
    let normal = |value: &str| {
        let slashed = value.replace('\\', "/");
        if fold {
            slashed.to_lowercase()
        } else {
            slashed
        }
    };
    let pattern: Vec<char> = normal(pattern).chars().collect();
    let text: Vec<char> = normal(text).chars().collect();
    glob(&pattern, &text)
}

struct Walker {
    name: String,
    risky: Vec<(String, String)>,
    visiting: Vec<PathBuf>,
    home: Option<PathBuf>,
    git_dir: Option<PathBuf>,
    found: Option<String>,
    unknown: bool,
}

impl Walker {
    fn expand(&self, value: &str, file: &Path) -> Option<PathBuf> {
        if let Some(rest) = value.strip_prefix("~/") {
            return self.home.as_ref().map(|home| home.join(rest));
        }
        let path = PathBuf::from(value);
        if path.is_absolute() {
            return Some(path);
        }
        file.parent().map(|parent| parent.join(path))
    }

    fn gitdir(&self, pattern: &str, file: &Path, fold: bool) -> Option<bool> {
        let Some(git_dir) = self.git_dir.as_ref() else {
            return Some(false);
        };
        let mut pattern = if let Some(rest) = pattern.strip_prefix("~/") {
            self.home
                .as_ref()?
                .join(rest)
                .to_string_lossy()
                .into_owned()
        } else if let Some(rest) = pattern.strip_prefix("./") {
            file.parent()?.join(rest).to_string_lossy().into_owned()
        } else {
            pattern.to_string()
        };
        if !(pattern.starts_with('/') || pattern.starts_with("**/") || pattern.contains(':')) {
            pattern = format!("**/{pattern}");
        }
        if pattern.ends_with('/') {
            pattern.push_str("**");
        }
        let target = format!("{}/", git_dir.to_string_lossy().replace('\\', "/"));
        Some(
            matches(&pattern, &target, fold)
                || matches(&pattern, target.trim_end_matches('/'), fold),
        )
    }

    fn branch(&self, pattern: &str) -> Option<bool> {
        let Some(git_dir) = self.git_dir.as_ref() else {
            return Some(false);
        };
        let head = match crate::capability::repo_config::bounded_text(&git_dir.join("HEAD"), 4096) {
            crate::capability::repo_config::Bounded::Text(text) => text,
            _ => return Some(false),
        };
        let Some(branch) = head.trim().strip_prefix("ref: refs/heads/") else {
            return Some(false);
        };
        let pattern = if pattern.ends_with('/') {
            format!("{pattern}**")
        } else {
            pattern.to_string()
        };
        Some(matches(&pattern, branch, false))
    }

    fn condition(&self, condition: &str, file: &Path) -> Option<bool> {
        if let Some(pattern) = condition.strip_prefix("gitdir:") {
            return self.gitdir(pattern, file, false);
        }
        if let Some(pattern) = condition.strip_prefix("gitdir/i:") {
            return self.gitdir(pattern, file, true);
        }
        if condition.starts_with("hasconfig:") {
            return Some(false);
        }
        condition
            .strip_prefix("onbranch:")
            .and_then(|pattern| self.branch(pattern))
    }

    fn include(&mut self, value: &str, file: &Path, depth: usize) {
        if crate::capability::repo_config::special(Path::new(value)) {
            self.unknown = true;
            return;
        }
        match self.expand(value, file) {
            Some(path) => self.visit(&path, depth + 1),
            None => self.unknown = true,
        }
    }

    fn entry(&mut self, entry: &Entry, file: &Path, depth: usize) {
        let full = match &entry.subsection {
            Some(sub) => format!("{}.{sub}.{}", entry.section, entry.key),
            None => format!("{}.{}", entry.section, entry.key),
        };
        if crate::capability::repo_config::risky_key(&full, &entry.value) {
            self.risky
                .push((full.to_ascii_lowercase(), entry.value.clone()));
        }
        match (entry.section.as_str(), entry.key.as_str()) {
            ("alias", key) if entry.subsection.is_none() && key == self.name => {
                self.found = Some(entry.value.clone());
            }
            ("include", "path") if entry.subsection.is_none() => {
                self.include(&entry.value, file, depth)
            }
            ("includeif", "path") => {
                let condition = entry.subsection.as_deref().unwrap_or_default();
                match self.condition(condition, file) {
                    Some(true) => self.include(&entry.value, file, depth),
                    Some(false) => {}
                    None => self.unknown = true,
                }
            }
            _ => {}
        }
    }

    fn visit(&mut self, file: &Path, depth: usize) {
        if depth > MAX_INCLUDE_DEPTH {
            self.unknown = true;
            return;
        }
        let canonical = dunce::canonicalize(file).unwrap_or_else(|_| file.to_path_buf());
        if self.visiting.contains(&canonical) {
            self.unknown = true;
            return;
        }
        let entries = match parsed(file) {
            Parsed::Entries(entries) => entries,
            Parsed::Missing => return,
            Parsed::Refused => {
                self.unknown = true;
                return;
            }
        };
        self.visiting.push(canonical);
        for entry in &entries {
            self.entry(entry, file, depth);
        }
        self.visiting.pop();
    }
}

fn located(base: &Path, value: &str) -> PathBuf {
    let path = PathBuf::from(value);
    if path.is_absolute() {
        path
    } else {
        base.join(path)
    }
}

fn default_system() -> Vec<PathBuf> {
    if cfg!(test) {
        return Vec::new();
    }
    SYSTEM
        .get_or_init(|| {
            let mut files = vec![PathBuf::from("/etc/gitconfig")];
            let exec = crate::tools::trusted_program::git_command()
                .ok()
                .and_then(|mut git| {
                    git.arg("--exec-path")
                        .stdin(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .output()
                        .ok()
                        .filter(|output| output.status.success())
                        .map(|output| PathBuf::from(String::from_utf8_lossy(&output.stdout).trim()))
                });
            if let Some(exec) = exec {
                files.extend(
                    exec.ancestors()
                        .take(5)
                        .map(|folder| folder.join("etc").join("gitconfig"))
                        .find(|file| file.is_file()),
                );
            }
            files.push(PathBuf::from("C:/Program Files/Git/etc/gitconfig"));
            files.dedup();
            files
        })
        .clone()
}

fn real(name: &str) -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    std::env::var_os(name).map(PathBuf::from)
}

fn home_of(context: &AliasContext, shell: &Path) -> Option<PathBuf> {
    context
        .home
        .as_deref()
        .map(|home| located(shell, home))
        .or_else(|| real("HOME"))
        .or_else(|| real("USERPROFILE"))
}

fn files(
    cwd: &Path,
    context: &AliasContext,
    dirs: Option<&(PathBuf, PathBuf)>,
) -> (Vec<PathBuf>, Option<PathBuf>) {
    let shell = context
        .shell_directory
        .as_deref()
        .map_or_else(|| cwd.to_path_buf(), |folder| located(cwd, folder));
    let home = home_of(context, &shell);
    let mut files = Vec::new();
    if !context.no_system {
        match context.system.as_deref() {
            Some(system) => files.push(located(&shell, system)),
            None => files.extend(default_system()),
        }
    }
    let xdg = context
        .xdg
        .as_deref()
        .map(|xdg| located(&shell, xdg))
        .or_else(|| {
            context
                .home
                .is_none()
                .then(|| real("XDG_CONFIG_HOME"))
                .flatten()
        });
    match context.global.as_deref() {
        Some(global) => files.push(located(&shell, global)),
        None => {
            files.extend(
                xdg.map(|folder| folder.join("git").join("config"))
                    .or_else(|| {
                        home.as_ref()
                            .map(|home| home.join(".config").join("git").join("config"))
                    }),
            );
            files.extend(home.as_ref().map(|home| home.join(".gitconfig")));
        }
    }
    if let Some((git_dir, common)) = dirs {
        files.push(common.join("config"));
        files.push(git_dir.join("config.worktree"));
    }
    (files, home)
}

pub(crate) fn alias(cwd: &Path, context: &AliasContext, name: &str) -> ConfigLookup {
    let base = context
        .directory
        .as_deref()
        .map_or_else(|| cwd.to_path_buf(), |folder| located(cwd, folder));
    let dirs = crate::capability::repo_config::config_dirs(&base);
    let git_dir = dirs.as_ref().map(|(git_dir, _)| git_dir.clone());
    let (files, home) = files(cwd, context, dirs.as_ref());
    let mut walker = Walker {
        name: name.to_lowercase(),
        home,
        git_dir,
        found: None,
        unknown: false,
        risky: Vec::new(),
        visiting: Vec::new(),
    };
    for file in &files {
        walker.visit(file, 0);
    }
    let alias = match (walker.unknown, walker.found) {
        (true, _) => AliasLookup::Unknown,
        (false, Some(value)) => AliasLookup::Found(value),
        (false, None) => AliasLookup::Missing,
    };
    ConfigLookup {
        alias,
        risky: walker.risky,
    }
}

#[cfg(test)]
#[path = "config_lookup_tests.rs"]
mod tests;
