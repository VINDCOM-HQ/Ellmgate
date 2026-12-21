use crate::capability::analysis::located::Hop;
use crate::capability::analysis::{Analysis, Scope};
use crate::capability::classes::{ExecClass, RepositoryCode};
use crate::capability::{known, programs};

pub(super) fn plain_folder(text: &str) -> bool {
    !text.starts_with('~') && !text.contains(['$', '%', '`', '*', '?'])
}

pub(super) fn joined_folders(parts: &[String]) -> Option<String> {
    parts.iter().fold(None, |acc: Option<String>, part| {
        Some(match acc {
            Some(base) if !std::path::Path::new(part).is_absolute() => format!("{base}/{part}"),
            _ => part.clone(),
        })
    })
}

pub(super) const MAX_GIT_CANDIDATES: usize = 8;
pub(super) const UNFOLLOWED: &str = "git after a location change that cannot be followed";

pub(super) fn hop_candidates(hops: &[Hop]) -> Result<Vec<Vec<String>>, &'static str> {
    let mut candidates = vec![Vec::new()];
    for hop in hops {
        let (folder, optional) = match hop {
            Hop::To(spelled) => (spelled, false),
            Hop::Maybe(spelled) => (spelled, true),
            Hop::Unknown => return Err(UNFOLLOWED),
        };
        if folder.dynamic || !plain_folder(&folder.text) {
            return Err(UNFOLLOWED);
        }
        let moved: Vec<Vec<String>> = candidates
            .iter()
            .map(|parts| parts.iter().cloned().chain([folder.text.clone()]).collect())
            .collect();
        candidates = if optional {
            candidates.into_iter().chain(moved).collect()
        } else {
            moved
        };
        if candidates.len() > MAX_GIT_CANDIDATES {
            return Err(UNFOLLOWED);
        }
    }
    Ok(candidates)
}

pub(super) fn git_options(words: &[&str]) -> Result<Vec<String>, &'static str> {
    let mut parts = Vec::new();
    let mut index = 0;
    while let Some(word) = words.get(index) {
        match *word {
            "-C" => {
                parts.extend(words.get(index + 1).map(|next| next.to_string()));
                index += 2;
            }
            text if text.starts_with("-C") => {
                parts.push(text[2..].to_string());
                index += 1;
            }
            text if text.starts_with("--git-dir") || text.starts_with("--work-tree") => {
                return Err("git with --git-dir or --work-tree");
            }
            "-c" | "--namespace" | "--exec-path" | "--config-env" | "--super-prefix" => index += 2,
            text if text.starts_with('-') => index += 1,
            _ => break,
        }
    }
    if parts.iter().any(|part| !plain_folder(part)) {
        return Err("git in a folder that cannot be followed");
    }
    Ok(parts)
}

pub(super) fn git_directories(
    words: &[&str],
    hops: &[Hop],
) -> Result<Vec<Option<String>>, &'static str> {
    let options = git_options(words)?;
    Ok(hop_candidates(hops)?
        .into_iter()
        .map(|parts| {
            let all: Vec<String> = parts.into_iter().chain(options.iter().cloned()).collect();
            joined_folders(&all)
        })
        .collect())
}

pub(super) fn strongest(codes: impl Iterator<Item = RepositoryCode>) -> RepositoryCode {
    codes.fold(RepositoryCode::None, |found, code| match (found, code) {
        (RepositoryCode::Config, _) | (_, RepositoryCode::Config) => RepositoryCode::Config,
        (RepositoryCode::Hooks, _) | (_, RepositoryCode::Hooks) => RepositoryCode::Hooks,
        _ => RepositoryCode::None,
    })
}

pub(in crate::capability) fn git_repository(
    words: &[&str],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let directories = match git_directories(words, &analysis.locations.hops) {
        Ok(directories) => directories,
        Err(reason) => {
            analysis.refuse_read_only(reason);
            return;
        }
    };
    let code = strongest(
        directories
            .iter()
            .map(|directory| scope.surroundings.repository(directory.as_deref())),
    );
    match code {
        RepositoryCode::Config => {
            analysis.class(ExecClass::CodeLoading);
            analysis.refuse_read_only("repository git config runs code");
        }
        RepositoryCode::Hooks => {
            let runs_hooks = programs::git_subcommand(words)
                .and_then(|position| words.get(position))
                .is_some_and(|subcommand| known::git_runs_hooks(subcommand));
            if runs_hooks {
                analysis.class(ExecClass::ProjectRunner);
            }
        }
        RepositoryCode::None => {}
    }
}
