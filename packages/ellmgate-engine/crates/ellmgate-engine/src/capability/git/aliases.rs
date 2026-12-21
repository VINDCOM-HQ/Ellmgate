use super::config_lookup::{AliasContext, AliasLookup};
use super::repository::{git_options, hop_candidates, joined_folders};
use crate::capability::Capability;
use crate::capability::analysis::{Analysis, Dialect, Scope};
use crate::capability::words::Word;

pub(super) const GIT_COMMANDS: [&str; 149] = [
    "add",
    "am",
    "annotate",
    "apply",
    "archive",
    "bisect",
    "blame",
    "branch",
    "bugreport",
    "bundle",
    "cat-file",
    "check-attr",
    "check-ignore",
    "check-mailmap",
    "check-ref-format",
    "checkout",
    "checkout-index",
    "cherry",
    "cherry-pick",
    "citool",
    "clean",
    "clone",
    "column",
    "commit",
    "commit-graph",
    "commit-tree",
    "config",
    "count-objects",
    "credential",
    "credential-cache",
    "credential-store",
    "daemon",
    "describe",
    "diagnose",
    "diff",
    "diff-files",
    "diff-index",
    "diff-tree",
    "difftool",
    "fast-export",
    "fast-import",
    "fetch",
    "fetch-pack",
    "filter-branch",
    "fmt-merge-msg",
    "for-each-ref",
    "for-each-repo",
    "format-patch",
    "fsck",
    "fsmonitor--daemon",
    "gc",
    "get-tar-commit-id",
    "grep",
    "gui",
    "hash-object",
    "help",
    "hook",
    "http-backend",
    "index-pack",
    "init",
    "instaweb",
    "interpret-trailers",
    "log",
    "ls-files",
    "ls-remote",
    "ls-tree",
    "mailinfo",
    "mailsplit",
    "maintenance",
    "merge",
    "merge-base",
    "merge-file",
    "merge-index",
    "merge-tree",
    "mergetool",
    "mktag",
    "mktree",
    "multi-pack-index",
    "mv",
    "name-rev",
    "notes",
    "pack-objects",
    "pack-redundant",
    "pack-refs",
    "patch-id",
    "prune",
    "prune-packed",
    "pull",
    "push",
    "range-diff",
    "read-tree",
    "rebase",
    "receive-pack",
    "reflog",
    "remote",
    "repack",
    "replace",
    "replay",
    "request-pull",
    "rerere",
    "reset",
    "restore",
    "rev-list",
    "rev-parse",
    "revert",
    "rm",
    "send-email",
    "send-pack",
    "shortlog",
    "show",
    "show-branch",
    "show-index",
    "show-ref",
    "sparse-checkout",
    "stage",
    "stash",
    "status",
    "stripspace",
    "submodule",
    "switch",
    "symbolic-ref",
    "tag",
    "unpack-file",
    "unpack-objects",
    "update-index",
    "update-ref",
    "update-server-info",
    "upload-archive",
    "upload-pack",
    "var",
    "verify-commit",
    "verify-pack",
    "verify-tag",
    "version",
    "whatchanged",
    "worktree",
    "write-tree",
    "lfs",
    "credential-manager",
    "init-db",
    "backfill",
    "refs",
    "merge-one-file",
    "fsck-objects",
    "shell",
    "sh-setup",
    "web--browse",
    "difftool--helper",
    "imap-send",
];

pub(in crate::capability) fn plain(text: &str) -> bool {
    text.chars()
        .all(|c| c.is_ascii_alphanumeric() || "._/:=@%+-,~".contains(c))
}

pub(in crate::capability) fn quoted(word: &Word) -> Option<String> {
    if plain(&word.text) {
        Some(word.text.clone())
    } else if !word.text.contains('\'') {
        Some(format!("'{}'", word.text))
    } else {
        None
    }
}

pub(super) fn setting_value(setting: &str, prefix: &str) -> Option<String> {
    let head = setting.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| setting[prefix.len()..].to_string())
}

pub(super) fn command_line_alias(globals: &[Word], name: &str) -> Option<String> {
    let wanted = format!("alias.{name}=");
    globals.iter().enumerate().rev().find_map(|(index, word)| {
        let setting = if word.text == "-c" {
            globals.get(index + 1).map(|next| next.text.clone())
        } else {
            word.text.strip_prefix("-c").map(str::to_string)
        }?;
        setting_value(&setting, &wanted)
    })
}

pub(super) const UNKNOWN_CONTEXT_VARIABLES: [&str; 4] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG",
];

pub(super) fn environment_alias(env: &[(String, String, bool)], name: &str) -> Option<String> {
    let value = |wanted: &str| {
        env.iter()
            .rev()
            .find(|(variable, _, _)| variable == wanted)
            .map(|(_, value, _)| value.clone())
    };
    let count: usize = value("GIT_CONFIG_COUNT")?.parse().ok()?;
    let wanted = format!("alias.{name}");
    (0..count.min(64)).rev().find_map(|index| {
        let key = value(&format!("GIT_CONFIG_KEY_{index}"))?;
        key.eq_ignore_ascii_case(&wanted)
            .then(|| value(&format!("GIT_CONFIG_VALUE_{index}")))
            .flatten()
    })
}

pub(super) fn includes_config(words: &[&str], env: &[(String, String, bool)]) -> bool {
    let named = |text: &str| {
        let lower = text.to_ascii_lowercase();
        lower.starts_with("include.") || lower.starts_with("includeif.")
    };
    let flagged = words
        .windows(2)
        .any(|pair| pair[0] == "-c" && named(pair[1]))
        || words
            .iter()
            .any(|word| word.strip_prefix("-c").is_some_and(named));
    flagged
        || env
            .iter()
            .any(|(name, value, _)| name.starts_with("GIT_CONFIG_KEY_") && named(value))
}

pub(super) fn alias_context(words: &[&str], analysis: &Analysis) -> Option<AliasContext> {
    if analysis.locations.hidden
        || analysis.locations.config_env
        || includes_config(words, &analysis.command_env)
    {
        return None;
    }
    let candidates = hop_candidates(&analysis.locations.hops).ok()?;
    let [hops] = candidates.as_slice() else {
        return None;
    };
    let options = git_options(words).ok()?;
    let mut context = AliasContext {
        shell_directory: joined_folders(hops),
        directory: joined_folders(&hops.iter().cloned().chain(options).collect::<Vec<_>>()),
        ..AliasContext::default()
    };
    for (name, value, dynamic) in &analysis.command_env {
        let relevant = matches!(
            name.as_str(),
            "HOME"
                | "XDG_CONFIG_HOME"
                | "GIT_CONFIG_GLOBAL"
                | "GIT_CONFIG_SYSTEM"
                | "GIT_CONFIG_NOSYSTEM"
        ) || name.starts_with("GIT_CONFIG_");
        if UNKNOWN_CONTEXT_VARIABLES.contains(&name.as_str())
            || (relevant && (*dynamic || value.contains(['$', '`'])))
        {
            return None;
        }
        match name.as_str() {
            "HOME" => context.home = Some(value.clone()),
            "XDG_CONFIG_HOME" => context.xdg = Some(value.clone()),
            "GIT_CONFIG_GLOBAL" => context.global = Some(value.clone()),
            "GIT_CONFIG_SYSTEM" => context.system = Some(value.clone()),
            "GIT_CONFIG_NOSYSTEM" => context.no_system = !value.is_empty(),
            _ => {}
        }
    }
    Some(context)
}

pub(in crate::capability) fn configured(
    name: &str,
    context: Option<AliasContext>,
    scope: &Scope<'_>,
) -> AliasLookup {
    let Some(context) = context else {
        return AliasLookup::Unknown;
    };
    let key = format!("{name}\u{0}{context:?}");
    if let Some(known) = scope.shared.aliases.borrow().get(&key) {
        return known.clone();
    }
    let found = scope.surroundings.git_alias(&context, name).alias;
    scope.shared.aliases.borrow_mut().insert(key, found.clone());
    found
}

pub(in crate::capability) fn expand(
    expansion: &str,
    call: (&[Word], &[Word]),
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let (globals, rest) = call;
    if let Some(code) = expansion.strip_prefix('!') {
        analysis.run_code(code);
        analysis.absorb_process(scope.nested(code, Dialect::Posix));
        return;
    }
    match expanded_command(globals, expansion, rest) {
        Some(command) => analysis.absorb_process(scope.nested(&command, Dialect::Posix)),
        None => analysis.run_code(expansion),
    }
}

pub(super) fn expanded_command(globals: &[Word], expansion: &str, rest: &[Word]) -> Option<String> {
    let kept: Vec<String> = globals
        .iter()
        .map(quoted)
        .collect::<Option<Vec<String>>>()?;
    let rest: Vec<String> = rest.iter().map(quoted).collect::<Option<Vec<String>>>()?;
    Some(format!(
        "git {} {} {}",
        kept.join(" "),
        expansion,
        rest.join(" ")
    ))
}

pub(in crate::capability) fn git_alias(
    args: &[Word],
    position: usize,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let Some(sub) = args.get(position) else {
        return;
    };
    if sub.dynamic || GIT_COMMANDS.contains(&sub.text.as_str()) {
        return;
    }
    analysis.add(Capability::ArbitraryCode);
    let name = sub.text.to_ascii_lowercase();
    if scope.shared.chain.borrow().contains(&name) {
        analysis.exhausted();
        return;
    }
    let globals = &args[..position];
    let rest = &args[position + 1..];
    let words: Vec<&str> = globals.iter().map(|word| word.text.as_str()).collect();
    let inline = command_line_alias(globals, &sub.text)
        .or_else(|| environment_alias(&analysis.command_env, &sub.text));
    let expansion = match inline {
        Some(value) => value,
        None => match configured(&name, alias_context(&words, analysis), scope) {
            AliasLookup::Found(value) => value,
            AliasLookup::Missing => return,
            AliasLookup::Unknown => {
                if let AliasLookup::Found(text) =
                    configured(&name, Some(AliasContext::default()), scope)
                {
                    analysis.run_code(text.strip_prefix('!').unwrap_or(&text));
                }
                analysis.exhausted();
                return;
            }
        },
    };
    scope.shared.chain.borrow_mut().push(name);
    expand(&expansion, (globals, rest), scope, analysis);
    scope.shared.chain.borrow_mut().pop();
}
