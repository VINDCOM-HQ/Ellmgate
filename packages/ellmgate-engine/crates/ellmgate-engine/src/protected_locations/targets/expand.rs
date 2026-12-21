use super::*;

fn identifier(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

fn drive_relative(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() >= 2
        && bytes[1] == b':'
        && bytes[0].is_ascii_alphabetic()
        && !matches!(bytes.get(2), None | Some(b'/' | b'\\'))
}

impl Resolver<'_> {
    pub(super) fn value(&self, name: &str, dialect: Dialect) -> Option<String> {
        let upper = name.to_ascii_uppercase();
        if !SAFE_VARIABLES.contains(&upper.as_str()) {
            return None;
        }
        if upper == "PWD" {
            return Some(self.start.to_string_lossy().into_owned());
        }
        let home = || Some(self.env.home.to_string_lossy().into_owned());
        let found = match dialect {
            Dialect::Posix => self.env.exact_var(name).map(str::to_string),
            Dialect::PowerShell | Dialect::Cmd => self.env.var(name).map(str::to_string),
        };
        found.or_else(|| {
            matches!(upper.as_str(), "HOME" | "USERPROFILE")
                .then(home)
                .flatten()
        })
    }

    pub(super) fn tilde(&self, word: &Spelled, dialect: Dialect) -> Option<Option<String>> {
        if dialect == Dialect::Cmd || !word.text.starts_with('~') {
            return None;
        }
        let rest = &word.text[1..];
        if word.quoted || !(rest.is_empty() || rest.starts_with(['/', '\\'])) {
            return Some(None);
        }
        Some(Some(format!("{}{rest}", self.env.home.to_string_lossy())))
    }

    pub(super) fn expand(
        &self,
        word: &Spelled,
        dialect: Dialect,
        cwd: Option<&Path>,
    ) -> Option<String> {
        if let Some(expanded) = self.tilde(word, dialect) {
            return expanded;
        }
        let text = if word.dynamic {
            match dialect {
                Dialect::Posix => self.posix_vars(&word.text)?,
                Dialect::PowerShell => self.powershell_vars(&word.text, cwd)?,
                Dialect::Cmd => self.cmd_vars(&word.text, cwd)?,
            }
        } else {
            word.text.clone()
        };
        let leftover = dialect == Dialect::Posix && word.dynamic && text.contains('`');
        let remote = self.env.windows()
            && paths::remote(&paths::windows_form(&text, self.env.var("COMPUTERNAME")));
        let refused = leftover || remote || (self.env.windows() && drive_relative(&text));
        (!refused).then_some(text)
    }

    pub(super) fn posix_vars(&self, text: &str) -> Option<String> {
        let mut out = String::new();
        let mut rest = text;
        while let Some(at) = rest.find('$') {
            out.push_str(&rest[..at]);
            let after = &rest[at + 1..];
            let (name, used) = match after.strip_prefix('{') {
                Some(inner) => {
                    let close = inner.find('}')?;
                    (&inner[..close], close + 2)
                }
                None => {
                    let length = after.find(|c: char| !identifier(c)).unwrap_or(after.len());
                    (&after[..length], length)
                }
            };
            let plain = !name.is_empty()
                && name.chars().all(identifier)
                && !name.starts_with(|c: char| c.is_ascii_digit());
            if !plain {
                return None;
            }
            out.push_str(&self.value(name, Dialect::Posix)?);
            rest = &after[used..];
        }
        out.push_str(rest);
        Some(out)
    }

    pub(super) fn powershell_vars(&self, text: &str, cwd: Option<&Path>) -> Option<String> {
        let mut out = String::new();
        let mut rest = text;
        while let Some(at) = rest.find('$') {
            out.push_str(&rest[..at]);
            let after = rest[at + 1..].trim_start_matches('{');
            let braced = rest[at + 1..].starts_with('{');
            let length = after
                .find(|c: char| !(identifier(c) || c == ':'))
                .unwrap_or(after.len());
            if length == 0 {
                out.push('$');
                rest = &rest[at + 1..];
                continue;
            }
            let name = after[..length].to_ascii_lowercase();
            let value = match name.as_str() {
                "home" => Some(self.env.home.to_string_lossy().into_owned()),
                "pwd" => cwd.map(|path| path.to_string_lossy().into_owned()),
                other => other
                    .strip_prefix("env:")
                    .and_then(|variable| self.value(variable, Dialect::PowerShell)),
            }?;
            out.push_str(&value);
            let skip = length + usize::from(braced && after[length..].starts_with('}'));
            rest = &after[skip..];
        }
        out.push_str(rest);
        Some(out)
    }

    pub(super) fn cmd_vars(&self, text: &str, cwd: Option<&Path>) -> Option<String> {
        if text.contains('!') {
            return None;
        }
        let mut out = String::new();
        let mut parts = text.split('%');
        out.push_str(parts.next().unwrap_or_default());
        while let Some(name) = parts.next() {
            let tail = parts.next()?;
            let value = if name.eq_ignore_ascii_case("cd") {
                cwd.map(|path| path.to_string_lossy().into_owned())
            } else if name.chars().all(identifier) && !name.is_empty() {
                self.value(name, Dialect::Cmd)
            } else {
                None
            }?;
            out.push_str(&value);
            out.push_str(tail);
        }
        Some(out)
    }

    pub(super) fn walk(&self, hops: &[Hop], dialect: Dialect) -> Option<Vec<PathBuf>> {
        let mut bases = vec![self.start.clone()];
        for hop in hops {
            let (word, keep) = match hop {
                Hop::To(word) => (word, false),
                Hop::Maybe(word) => (word, true),
                Hop::Unknown => return None,
            };
            let single = bases.first().filter(|_| bases.len() == 1).cloned();
            let text = self.expand(word, dialect, single.as_deref())?;
            let mut next: Vec<PathBuf> = bases
                .iter()
                .map(|base| paths::absolute(self.env, base, &text))
                .collect();
            if keep {
                next.extend(bases.iter().cloned());
            }
            let mut seen = HashSet::new();
            next.retain(|path| seen.insert(path.clone()));
            if next.len() > MAX_CWDS {
                return None;
            }
            bases = next;
        }
        Some(bases)
    }
}
