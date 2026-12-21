use std::path::{Component, Path, PathBuf};

use super::Environment;

const PROVIDER_PREFIXES: [&str; 2] = ["microsoft.powershell.core\\filesystem::", "filesystem::"];
const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "::1"];

fn existing_prefix(path: &Path) -> Option<(PathBuf, Vec<std::ffi::OsString>)> {
    let mut tail = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        if let Ok(resolved) = dunce::canonicalize(&current) {
            tail.reverse();
            return Some((resolved, tail));
        }
        let name = current.file_name()?.to_os_string();
        tail.push(name);
        if !current.pop() {
            return None;
        }
    }
}

fn walk(path: &Path) -> PathBuf {
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => current.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                current = dunce::canonicalize(&current).unwrap_or(current);
                current.pop();
            }
            Component::Normal(name) => {
                current.push(name);
                if let Ok(resolved) = dunce::canonicalize(&current) {
                    current = resolved;
                }
            }
        }
    }
    current
}

pub(crate) fn lexical(path: &Path) -> PathBuf {
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                current.pop();
            }
            other => current.push(other.as_os_str()),
        }
    }
    current
}

pub(crate) fn remote(text: &str) -> bool {
    let slashed = text.replace('/', "\\").to_ascii_uppercase();
    let device = slashed
        .strip_prefix("\\\\?\\")
        .or_else(|| slashed.strip_prefix("\\\\.\\"));
    match device {
        Some(rest) => {
            let bytes = rest.as_bytes();
            !(bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        }
        None => slashed.starts_with("\\\\"),
    }
}

pub(crate) fn canonical(path: &Path) -> PathBuf {
    if remote(&path.to_string_lossy()) {
        return lexical(path);
    }
    if let Ok(resolved) = dunce::canonicalize(path) {
        return resolved;
    }
    let plain = path
        .components()
        .all(|component| !matches!(component, Component::ParentDir | Component::CurDir));
    if plain && let Some((prefix, tail)) = existing_prefix(path) {
        return tail
            .into_iter()
            .fold(prefix, |built, name| built.join(name));
    }
    walk(path)
}

fn strip_provider(text: &str) -> &str {
    let lower = text.to_ascii_lowercase();
    PROVIDER_PREFIXES
        .iter()
        .find(|prefix| lower.starts_with(*prefix))
        .map_or(text, |prefix| &text[prefix.len()..])
}

fn drive_share(rest: &str, machine: Option<&str>) -> Option<String> {
    let mut parts = rest.splitn(3, '\\');
    let host = parts.next()?.to_ascii_lowercase();
    let share = parts.next()?;
    let local = LOOPBACK_HOSTS.contains(&host.as_str())
        || machine.is_some_and(|name| name.eq_ignore_ascii_case(&host));
    let drive = share
        .strip_suffix('$')
        .filter(|letter| letter.len() == 1 && letter.chars().all(|c| c.is_ascii_alphabetic()))?;
    local.then(|| format!("{drive}:\\{}", parts.next().unwrap_or_default()))
}

fn msys_drive(text: &str) -> Option<String> {
    let rest = text
        .strip_prefix("/cygdrive/")
        .or_else(|| text.strip_prefix("/mnt/"))
        .or_else(|| text.strip_prefix('/'))?;
    let mut chars = rest.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    let after = chars.as_str();
    (after.is_empty() || after.starts_with('/'))
        .then(|| format!("{letter}:\\{}", after.trim_start_matches('/')))
}

fn trim_component(name: &str) -> &str {
    if name == "." || name == ".." {
        return name;
    }
    let trimmed = name.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() { name } else { trimmed }
}

pub(crate) fn windows_form(raw: &str, machine: Option<&str>) -> String {
    let unprovided = strip_provider(raw);
    let slashed = unprovided.replace('/', "\\");
    let upper = slashed.to_ascii_uppercase();
    let unc = ["\\\\?\\UNC\\", "\\\\.\\UNC\\"]
        .iter()
        .find(|prefix| upper.starts_with(*prefix))
        .map(|prefix| format!("\\\\{}", &slashed[prefix.len()..]));
    let drive_device = ["\\\\?\\", "\\\\.\\"]
        .iter()
        .find(|prefix| upper.starts_with(*prefix))
        .map(|prefix| slashed[prefix.len()..].to_string())
        .filter(|rest| {
            let bytes = rest.as_bytes();
            bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
        });
    let device = unc.or(drive_device).unwrap_or(slashed);
    let local = device
        .strip_prefix("\\\\")
        .and_then(|rest| drive_share(rest, machine))
        .unwrap_or(device);
    let msys = msys_drive(&local.replace('\\', "/")).unwrap_or(local);
    msys.split('\\')
        .map(trim_component)
        .collect::<Vec<_>>()
        .join("\\")
}

fn expand_home(env: &Environment, text: &str) -> PathBuf {
    if text == "~" {
        return env.home.clone();
    }
    text.strip_prefix("~/")
        .or_else(|| text.strip_prefix("~\\"))
        .map_or_else(|| PathBuf::from(text), |rest| env.home.join(rest))
}

pub(crate) fn joined(env: &Environment, base: &Path, raw: &str) -> PathBuf {
    let unquoted = raw.trim().trim_matches(|c| c == '"' || c == '\'');
    let text = if env.windows() {
        windows_form(unquoted, env.machine())
    } else {
        unquoted.to_string()
    };
    let expanded = expand_home(env, &text);
    let drive_relative = env.windows()
        && (text.starts_with('\\') || text.starts_with('/'))
        && !text.starts_with("\\\\");
    if drive_relative {
        let drive: PathBuf = base
            .components()
            .take_while(|component| matches!(component, Component::Prefix(_) | Component::RootDir))
            .collect();
        return drive.join(text.trim_start_matches(['/', '\\']));
    }
    let windows_absolute = env.windows()
        && (text.starts_with("\\\\") || (text.len() >= 2 && text.as_bytes()[1] == b':'));
    if windows_absolute || expanded.is_absolute() || text.starts_with('/') {
        expanded
    } else {
        base.join(expanded)
    }
}

pub(crate) fn absolute(env: &Environment, base: &Path, raw: &str) -> PathBuf {
    env.canon(&joined(env, base, raw))
}

pub(crate) fn components(key: &str) -> Vec<&str> {
    key.split('/').filter(|part| !part.is_empty()).collect()
}

fn class_matches(class: &[char], name: char) -> bool {
    let (negated, body) = match class.first() {
        Some('!' | '^') => (true, &class[1..]),
        _ => (false, class),
    };
    let mut index = 0;
    let mut hit = false;
    while index < body.len() {
        if index + 2 < body.len() && body[index + 1] == '-' {
            hit |= body[index] <= name && name <= body[index + 2];
            index += 3;
        } else {
            hit |= body[index] == name;
            index += 1;
        }
    }
    hit != negated
}

fn single(pattern: &[char], at: usize, name: char) -> Option<usize> {
    match pattern.get(at)? {
        '?' => Some(at + 1),
        '[' => match pattern[at + 1..].iter().skip(1).position(|c| *c == ']') {
            Some(offset) => {
                let close = at + offset + 2;
                class_matches(&pattern[at + 1..close], name).then_some(close + 1)
            }
            None => (name == '[').then_some(at + 1),
        },
        literal => (*literal == name).then_some(at + 1),
    }
}

fn glob(pattern: &[char], name: &[char]) -> bool {
    let (mut p, mut n) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while n < name.len() {
        if pattern.get(p) == Some(&'*') {
            star = Some((p, n));
            p += 1;
            continue;
        }
        if let Some(next) = single(pattern, p, name[n]) {
            p = next;
            n += 1;
            continue;
        }
        match star {
            Some((star_at, matched)) => {
                p = star_at + 1;
                n = matched + 1;
                star = Some((star_at, matched + 1));
            }
            None => return false,
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

pub(crate) fn component_matches(pattern: &str, name: &str, dotglob: bool) -> bool {
    if pattern == "**" {
        return true;
    }
    if !dotglob && name.starts_with('.') && !pattern.starts_with('.') {
        return false;
    }
    let pattern: Vec<char> = pattern.chars().collect();
    let name: Vec<char> = name.chars().collect();
    glob(&pattern, &name)
}

pub(crate) fn has_glob(text: &str, braces: bool) -> bool {
    text.contains(['*', '?', '['])
        || (braces && text.contains('{') && text.contains('}') && text.contains([',', '.']))
}

const MAX_BRACES: usize = 256;
const MAX_BRACE_DEPTH: usize = 16;

fn brace_span(text: &str, open: usize) -> Option<(usize, Vec<usize>)> {
    let mut depth = 0usize;
    let mut commas = Vec::new();
    for (index, character) in text[open..].char_indices() {
        match character {
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some((open + index, commas));
                }
            }
            ',' if depth == 1 => commas.push(open + index),
            _ => {}
        }
    }
    None
}

fn braces_into(text: &str, depth: usize, out: &mut Vec<String>) -> bool {
    if depth > MAX_BRACE_DEPTH || out.len() > MAX_BRACES {
        return false;
    }
    let Some(open) = text.find('{') else {
        out.push(text.to_string());
        return true;
    };
    let Some((close, commas)) = brace_span(text, open) else {
        out.push(text.to_string());
        return true;
    };
    let (head, tail) = (&text[..open], &text[close + 1..]);
    if commas.is_empty() {
        let inner = &text[open + 1..close];
        let filled = if inner.contains("..") {
            "*"
        } else {
            &text[open..=close]
        };
        let rest = format!("{head}{filled}");
        let mut tails = Vec::new();
        if !braces_into(tail, depth + 1, &mut tails) {
            return false;
        }
        out.extend(tails.into_iter().map(|end| format!("{rest}{end}")));
        return out.len() <= MAX_BRACES;
    }
    let starts = std::iter::once(open + 1).chain(commas.iter().map(|comma| comma + 1));
    let ends = commas.iter().copied().chain(std::iter::once(close));
    for (start, end) in starts.zip(ends) {
        if !braces_into(
            &format!("{head}{}{tail}", &text[start..end]),
            depth + 1,
            out,
        ) {
            return false;
        }
    }
    out.len() <= MAX_BRACES
}

pub(crate) fn expand_braces(text: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    braces_into(text, 0, &mut out).then_some(out)
}

pub(crate) fn pattern(env: &Environment, base: &Path, text: &str) -> String {
    let joined_path = joined(env, base, text);
    let slashed = joined_path.to_string_lossy().replace('\\', "/");
    let parts: Vec<&str> = slashed.split('/').collect();
    let first_glob = parts
        .iter()
        .position(|part| has_glob(part, false))
        .unwrap_or(parts.len());
    let prefix = parts[..first_glob].join("/");
    let prefix = if prefix.is_empty() {
        String::from("/")
    } else {
        prefix
    };
    let literal = env.key(&env.canon(Path::new(&prefix)));
    let rest = parts[first_glob..].join("/");
    format!("{}/{rest}", literal.trim_end_matches('/'))
}

pub(crate) fn pattern_reaches(pattern: &[&str], place: &[&str], dotglob: bool) -> (bool, bool) {
    let mut index = 0;
    while index < pattern.len() && index < place.len() {
        if pattern[index] == "**" {
            return (true, true);
        }
        if !component_matches(pattern[index], place[index], dotglob) {
            return (false, false);
        }
        index += 1;
    }
    (pattern.len() >= place.len(), pattern.len() < place.len())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Identity {
    pub volume: u64,
    pub high: u64,
    pub low: u64,
    pub links: u64,
}

impl Identity {
    pub(crate) fn key(self) -> (u64, u64, u64) {
        (self.volume, self.high, self.low)
    }
}

#[cfg(unix)]
pub(crate) fn file_identity(path: &Path) -> Option<Identity> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path).ok()?;
    metadata.is_file().then(|| Identity {
        volume: metadata.dev(),
        high: 0,
        low: metadata.ino(),
        links: metadata.nlink(),
    })
}

#[cfg(windows)]
pub(crate) fn file_identity(path: &Path) -> Option<Identity> {
    if remote(&path.to_string_lossy()) {
        return None;
    }
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    windows_identity::of(path)
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn file_identity(_path: &Path) -> Option<Identity> {
    None
}

#[cfg(windows)]
#[path = "windows_identity.rs"]
mod windows_identity;
