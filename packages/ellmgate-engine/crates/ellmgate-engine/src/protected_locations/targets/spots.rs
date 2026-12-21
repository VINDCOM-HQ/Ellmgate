use super::*;

impl Resolver<'_> {
    pub(super) fn glob_writes(
        &self,
        bases: &[PathBuf],
        texts: &[String],
        change: Change,
    ) -> Vec<Found> {
        match self.workspace_matches(bases, texts) {
            Some(matches) => matches
                .into_iter()
                .map(|path| Found::Path(path, change))
                .collect(),
            None => vec![Found::Unresolved(change)],
        }
    }

    pub(super) fn workspace_matches(
        &self,
        bases: &[PathBuf],
        texts: &[String],
    ) -> Option<Vec<PathBuf>> {
        let workspace = self.env.key(&self.env.workspace);
        let mut found = Vec::new();
        for base in bases {
            for text in texts {
                let joined = paths::joined(self.env, base, text);
                let folder = joined.parent()?;
                let last = joined.file_name()?.to_string_lossy().into_owned();
                let folder_key = self.env.key(folder);
                let inside =
                    folder_key == workspace || folder_key.starts_with(&format!("{workspace}/"));
                if !inside || paths::has_glob(&folder.to_string_lossy(), true) {
                    return None;
                }
                let pattern = paths::pattern(self.env, base, text);
                if classify_pattern(self.env, &pattern, Change::Write, false).is_some() {
                    return None;
                }
                for entry in std::fs::read_dir(folder).ok()?.flatten() {
                    if !self.list_entry() {
                        return None;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if paths::component_matches(&last, &name, false) {
                        found.push(entry.path());
                        if found.len() > MAX_GLOB_MATCHES {
                            return None;
                        }
                    }
                }
            }
        }
        Some(found)
    }

    pub(super) fn list_entry(&self) -> bool {
        let used = self.listed.get() + 1;
        self.listed.set(used);
        used <= MAX_LISTED
    }

    pub(super) fn touch(&self) -> bool {
        let used = self.touched.get() + 1;
        self.touched.set(used);
        used <= MAX_TOUCHED
    }

    pub(super) fn spots(
        &self,
        word: &Spelled,
        change: Change,
        dialect: Dialect,
        bases: &[PathBuf],
    ) -> Vec<Found> {
        let single = bases
            .first()
            .filter(|_| bases.len() == 1)
            .map(PathBuf::as_path);
        let Some(text) = self.expand(word, dialect, single) else {
            return vec![Found::Unresolved(change)];
        };
        if discarded(&text, dialect) {
            return Vec::new();
        }
        let globbed = word.glob && paths::has_glob(&text, dialect == Dialect::Posix);
        let Some(texts) = spellings(text, globbed, dialect) else {
            return vec![Found::Unresolved(change)];
        };
        let mut found = Vec::new();
        let leftover_braces = texts
            .iter()
            .any(|text| text.contains('{') && text.contains(','));
        if leftover_braces {
            found.push(Found::Unresolved(change));
        }
        if globbed && change != Change::Remove && !leftover_braces {
            found.extend(self.glob_writes(bases, &texts, change));
        }
        for base in bases {
            for text in &texts {
                if !self.touch() {
                    return vec![Found::Unresolved(change)];
                }
                found.push(if globbed && paths::has_glob(text, false) {
                    Found::Pattern(
                        paths::pattern(self.env, base, text),
                        change,
                        dialect != Dialect::Posix,
                    )
                } else {
                    Found::Path(paths::absolute(self.env, base, text), change)
                });
            }
        }
        found
    }

    pub(super) fn destination(
        &self,
        located: &Located,
        bases: &[PathBuf],
        dialect: Dialect,
        shape: (bool, bool, &[Spelled]),
    ) -> Vec<Found> {
        let (fill, into, sources) = shape;
        let change = if fill { Change::Fill } else { Change::Write };
        let mut found = Vec::new();
        for spot in self.spots(&located.word, change, dialect, bases) {
            let Found::Path(dest, _) = spot else {
                found.push(spot);
                continue;
            };
            let folder = into || located.word.text.ends_with(['/', '\\']) || dest.is_dir();
            if !folder {
                found.push(Found::Path(dest, change));
                continue;
            }
            found.push(Found::Path(dest.clone(), Change::Write));
            for source in sources {
                let trimmed = source.text.trim_end_matches(['/', '\\']);
                let name = trimmed.rsplit(['/', '\\']).next().unwrap_or_default();
                let contents = source.dynamic
                    || source.glob
                    || source.text.ends_with(['/', '\\'])
                    || matches!(name, "" | "." | "..");
                let target = if contents {
                    dest.clone()
                } else {
                    paths::absolute(self.env, &dest, name)
                };
                found.push(Found::Path(target, change));
            }
        }
        found
    }

    pub(super) fn resolve(&self, located: &Located) -> Vec<Found> {
        let dialect = located.dialect.unwrap_or(Dialect::Posix);
        let Some(bases) = self.walk(&located.cwd, dialect) else {
            let change = match located.reach {
                Reach::Remove => Change::Remove,
                _ => Change::Write,
            };
            return vec![Found::Unresolved(change)];
        };
        match &located.reach {
            Reach::Write => self.spots(&located.word, Change::Write, dialect, &bases),
            Reach::Remove => self.spots(&located.word, Change::Remove, dialect, &bases),
            Reach::Fill => self.spots(&located.word, Change::Fill, dialect, &bases),
            Reach::Into => bases
                .into_iter()
                .map(|base| Found::Path(base, Change::Write))
                .collect(),
            Reach::Link => self
                .spots(&located.word, Change::Fill, dialect, &bases)
                .into_iter()
                .map(|found| match found {
                    Found::Path(path, _) => Found::Link(path),
                    other => other,
                })
                .collect(),
            Reach::Dest {
                fill,
                into,
                sources,
            } => self.destination(located, &bases, dialect, (*fill, *into, sources)),
        }
    }
}

fn spellings(text: String, globbed: bool, dialect: Dialect) -> Option<Vec<String>> {
    if globbed && dialect == Dialect::Posix {
        paths::expand_braces(&text)
    } else {
        Some(vec![text])
    }
}

fn discarded(text: &str, dialect: Dialect) -> bool {
    text.is_empty()
        || (dialect != Dialect::Posix
            && matches!(text.to_ascii_lowercase().as_str(), "nul" | "nul:" | "$null"))
}
