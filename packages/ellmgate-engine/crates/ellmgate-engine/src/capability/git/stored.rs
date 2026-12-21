use super::aliases::alias_context;
use crate::capability::analysis::{Analysis, Dialect, Scope};

pub(in crate::capability) fn stored_code(
    words: &[&str],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let Some(context) = alias_context(words, analysis) else {
        return;
    };
    let key = format!("\u{0}risky\u{0}{context:?}");
    let known = scope.shared.risky.borrow().get(&key).cloned();
    let risky = known.unwrap_or_else(|| {
        let found = scope.surroundings.git_alias(&context, "").risky;
        scope.shared.risky.borrow_mut().insert(key, found.clone());
        found
    });
    for (key, value) in risky {
        stored_value(&key, &value, scope, analysis);
    }
}

pub(super) const OWN_HELPERS: [&str; 7] = [
    "cache",
    "manager",
    "manager-core",
    "osxkeychain",
    "wincred",
    "libsecret",
    "store",
];
pub(super) const OWN_STORES: [&str; 4] = [
    "~/.git-credentials",
    "$HOME/.git-credentials",
    "~/.config/git/credentials",
    "$HOME/.config/git/credentials",
];

pub(super) fn own_helper(value: &str) -> bool {
    let words: Vec<&str> = value.split_whitespace().collect();
    let Some(first) = words.first() else {
        return true;
    };
    let name = first
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(first)
        .to_ascii_lowercase();
    let name = name.trim_end_matches(".exe");
    let name = name.strip_prefix("git-credential-").unwrap_or(name);
    if !OWN_HELPERS.contains(&name) {
        return false;
    }
    let file = words
        .iter()
        .position(|word| *word == "--file")
        .and_then(|at| words.get(at + 1).copied())
        .or_else(|| words.iter().find_map(|word| word.strip_prefix("--file=")));
    file.is_none_or(|file| OWN_STORES.contains(&file.replace('\\', "/").as_str()))
}

pub(super) fn stored_value(key: &str, value: &str, scope: &Scope<'_>, analysis: &mut Analysis) {
    if key == "core.sshcommand" {
        crate::capability::code::stored_transport(value, scope, analysis);
        return;
    }
    if key == "credential.helper" && own_helper(value) {
        return;
    }
    let code = value.strip_prefix('!').unwrap_or(value);
    let inner = scope.nested(code, Dialect::Posix);
    analysis.transported(code, &[]);
    analysis.locations.adopt(inner.locations.located);
}
