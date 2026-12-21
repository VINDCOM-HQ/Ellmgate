use super::*;

impl Resolver<'_> {
    pub(super) fn names_token(&self, token: &str, dialect: Dialect) -> Option<(Category, PathBuf)> {
        let spelled = Spelled {
            text: token.to_string(),
            dynamic: token.contains(['$', '%']),
            quoted: false,
            glob: false,
        };
        let expanded = self.expand(&spelled, dialect, Some(&self.start))?;
        let joined = paths::lexical(&paths::joined(self.env, &self.start, &expanded));
        let globbed = paths::has_glob(&expanded, true);
        names_place(self.env, &joined, globbed).map(|category| (category, joined))
    }

    pub(super) fn names_protected(
        &self,
        command: &str,
        dialect: Dialect,
        quiet: &[String],
    ) -> Option<(Category, PathBuf)> {
        let bounded: String = command.chars().take(MAX_COMMAND).collect();
        let separators = |c: char| c.is_whitespace() || ";|&<>()=\"'`".contains(c);
        bounded
            .split(separators)
            .filter(|token| !token.is_empty() && !quiet.iter().any(|value| value == token))
            .take(MAX_TOKENS)
            .find_map(|token| self.names_token(token, dialect))
    }

    pub(super) fn mention_named(&self, mention: &Mention, dialect: Dialect) -> Option<Found> {
        let bases = self
            .walk(&mention.cwd, dialect)
            .unwrap_or_else(|| vec![self.start.clone()]);
        let expanded = self.expand(&mention.word, dialect, bases.first().map(PathBuf::as_path))?;
        let globbed = mention.word.glob && paths::has_glob(&expanded, dialect == Dialect::Posix);
        bases.iter().find_map(|base| {
            let joined = paths::lexical(&paths::joined(self.env, base, &expanded));
            let named = match mention.kind {
                MentionKind::Broad => names_place(self.env, &joined, globbed),
                _ if globbed => names_place(self.env, &joined, true),
                _ => names_inside(self.env, &joined),
            }?;
            match mention.kind {
                MentionKind::Socket => occupied(&joined).then_some(Found::Named(named, joined)),
                _ => Some(Found::NamedRead(named, joined)),
            }
        })
    }

    pub(super) fn mentions_named(&self, analysis: &Analysis, dialect: Dialect) -> Option<Found> {
        analysis
            .locations
            .mentions
            .iter()
            .filter(|mention| !mention.quiet || mention.kind == MentionKind::Socket)
            .find_map(|mention| self.mention_named(mention, dialect))
    }

    pub(super) fn transport_named(&self, analysis: &Analysis, dialect: Dialect) -> Option<Found> {
        analysis.locations.transport.iter().find_map(|text| {
            self.names_protected(text, dialect, &analysis.locations.quiet)
                .map(|(category, path)| Found::NamedRead(category, path))
        })
    }

    pub(super) fn code_named(&self, analysis: &Analysis, dialect: Dialect) -> Option<Found> {
        let separators = |c: char| c.is_whitespace() || ";|&<>()=\"'`,[]{}+".contains(c);
        let mut budget = MAX_CODE;
        analysis.locations.code.iter().find_map(|code| {
            let bounded: String = code.chars().take(budget.min(MAX_COMMAND)).collect();
            budget = budget.saturating_sub(bounded.len());
            bounded
                .split(separators)
                .filter(|token| !token.is_empty())
                .take(MAX_TOKENS)
                .find_map(|token| {
                    let spelled = Spelled::plain(token);
                    let expanded = self.expand(&spelled, dialect, Some(&self.start))?;
                    let joined = paths::lexical(&paths::joined(self.env, &self.start, &expanded));
                    names_inside(self.env, &joined).map(|category| Found::Named(category, joined))
                })
        })
    }

    pub(super) fn opaque_named(&self, analysis: &Analysis, dialect: Dialect) -> Option<Found> {
        analysis.locations.opaque_args.iter().find_map(|word| {
            let expanded = self.expand(word, dialect, Some(&self.start))?;
            let joined = paths::lexical(&paths::joined(self.env, &self.start, &expanded));
            names_place(self.env, &joined, paths::has_glob(&expanded, true))
                .map(|category| Found::Named(category, joined))
        })
    }
}

fn occupied(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| !is_socket(&metadata))
}

#[cfg(unix)]
fn is_socket(metadata: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::FileTypeExt;
    metadata.file_type().is_socket()
}

#[cfg(not(unix))]
fn is_socket(metadata: &std::fs::Metadata) -> bool {
    let _ = metadata;
    false
}
