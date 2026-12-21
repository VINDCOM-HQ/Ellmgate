use crate::capability::Capability;
use crate::capability::analysis::located::{Located, Reach, Spelled};
use crate::capability::analysis::{Analysis, Dialect, Scope};
use crate::capability::programs::git_subcommand;
use crate::capability::words::Word;

const FOREACH_FLAGS: [&str; 3] = ["--recursive", "-q", "--quiet"];
const CLEAN_VALUES: [&str; 2] = ["-e", "--exclude"];

fn texts(words: &[Word]) -> Vec<&str> {
    words.iter().map(|word| word.text.as_str()).collect()
}

fn anchored(text: &str) -> bool {
    let bytes = text.as_bytes();
    text.starts_with(['/', '\\', '~', '$', '%', ':'])
        || (bytes.len() > 1 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
}

fn inside(word: &Word) -> bool {
    !word.dynamic
        && !word.text.is_empty()
        && !anchored(&word.text)
        && !word.text.split(['/', '\\']).any(|part| part == "..")
}

fn root(global: &[Word]) -> Option<Spelled> {
    let mut folders: Vec<&Word> = Vec::new();
    let mut index = 0;
    while let Some(word) = global.get(index) {
        index += 1;
        match word.text.as_str() {
            "-C" => folders.extend(global.get(index)),
            text if text.starts_with("--git-dir") || text.starts_with("--work-tree") => {
                return None;
            }
            text if text.starts_with("-C") => return None,
            _ => continue,
        }
        index += 1;
    }
    if folders.iter().any(|folder| folder.dynamic) {
        return None;
    }
    let joined = folders.iter().fold(String::from("."), |base, folder| {
        if anchored(&folder.text) {
            folder.text.clone()
        } else {
            format!("{base}/{}", folder.text)
        }
    });
    Some(Spelled::plain(&joined))
}

fn dry_run(rest: &[Word]) -> bool {
    rest.iter().any(|word| {
        word.text == "--dry-run"
            || (word.text.starts_with('-')
                && !word.text.starts_with("--")
                && word.text.contains('n'))
    })
}

fn clean(rest: &[Word], top: Spelled, analysis: &mut Analysis) {
    if dry_run(rest) {
        return;
    }
    let mut index = 0;
    while let Some(word) = rest.get(index) {
        index += 1;
        if CLEAN_VALUES.contains(&word.text.as_str()) {
            index += 1;
        } else if word.text != "--" && !word.text.starts_with('-') && !inside(word) {
            return;
        }
    }
    analysis.locate(top, Reach::Fill);
}

fn relative(located: &Located) -> bool {
    !located.word.dynamic && !anchored(&located.word.text)
}

fn escapes(inner: &Analysis) -> bool {
    let locations = &inner.locations;
    inner.indeterminate
        || locations.hidden
        || locations.unresolved
        || locations.moved
        || !locations.zones.is_empty()
        || locations
            .located
            .iter()
            .any(|located| located.word.dynamic || located.word.text.contains(".."))
        || locations
            .mentions
            .iter()
            .any(|mention| mention.word.text.contains(".."))
}

fn opaque(analysis: &mut Analysis) {
    analysis.add(Capability::ArbitraryCode);
    analysis.cannot_understand();
}

fn foreach(rest: &[Word], top: Option<Spelled>, scope: &Scope<'_>, analysis: &mut Analysis) {
    let start = rest
        .iter()
        .position(|word| !FOREACH_FLAGS.contains(&word.text.as_str()))
        .unwrap_or(rest.len());
    let body = &rest[start..];
    if body.is_empty() {
        return;
    }
    let mut inner = scope.nested(&crate::capability::words::join_raw(body), Dialect::Posix);
    let Some(top) = top.filter(|_| !body.iter().any(|word| word.dynamic) && !escapes(&inner))
    else {
        opaque(analysis);
        return;
    };
    inner.locations.located.retain(|located| !relative(located));
    analysis.locate(top, Reach::Fill);
    analysis.absorb_process(inner);
}

pub(in crate::capability) fn worktree_changes(
    args: &[Word],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let Some(position) = git_subcommand(&texts(args)) else {
        return;
    };
    let top = root(&args[..position]);
    let rest = &args[position + 1..];
    match args[position].text.as_str() {
        "clean" => {
            if let Some(top) = top {
                clean(rest, top, analysis);
            }
        }
        "submodule" if rest.first().is_some_and(|word| word.text == "foreach") => {
            foreach(&rest[1..], top, scope, analysis);
        }
        _ => {}
    }
}
