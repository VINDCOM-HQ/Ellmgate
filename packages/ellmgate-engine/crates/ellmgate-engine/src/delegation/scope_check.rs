use std::path::{Path, PathBuf};

use crate::capability::Analysis;
use crate::capability::classes::ExecClass;
use crate::protected_locations::Found;

use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShellScope {
    Inside,
    Outside,
    Unplaced,
}

struct Bound {
    root: String,
    glob: String,
}

const UNSEEN_CODE: [ExecClass; 8] = [
    ExecClass::Interpreter,
    ExecClass::InlineCode,
    ExecClass::ProjectRunner,
    ExecClass::PackageManager,
    ExecClass::Unknown,
    ExecClass::Relocated,
    ExecClass::Opaque,
    ExecClass::CodeLoading,
];

fn folded(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        text.to_lowercase()
    } else {
        text
    }
}

fn canonical_root(root: &str) -> PathBuf {
    dunce::canonicalize(root).unwrap_or_else(|_| PathBuf::from(root))
}

fn layer_bounds(layer: &[Value]) -> Vec<Bound> {
    scope_bounds(layer)
        .into_iter()
        .map(|(root, glob)| Bound {
            root: folded(&canonical_root(&root)),
            glob: if cfg!(windows) {
                glob.to_lowercase()
            } else {
                glob
            },
        })
        .collect()
}

fn scoped_layers(session_id: &str) -> Vec<Vec<Bound>> {
    ceilings(session_id)
        .iter()
        .map(|layer| layer_bounds(layer))
        .filter(|bounds| !bounds.is_empty())
        .collect()
}

fn within(bound: &Bound, path: &str) -> bool {
    path.strip_prefix(bound.root.trim_end_matches('/'))
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|relative| crate::permission::wildcard_match(relative, &bound.glob))
}

fn placed(layers: &[Vec<Bound>], path: &Path) -> Option<bool> {
    let resolved = crate::tools::path_guard::resolve(path).ok()?;
    let text = folded(&resolved);
    Some(
        layers
            .iter()
            .all(|layer| layer.iter().any(|bound| within(bound, &text))),
    )
}

fn runs_unseen_code(analysis: &Analysis) -> bool {
    analysis.unknown_write
        || analysis.indeterminate
        || UNSEEN_CODE.iter().any(|class| analysis.has_class(*class))
}

fn only_the_staged_launch(analysis: &Analysis) -> bool {
    analysis.locations.staged_launch
        && !analysis.locations.outside
        && !analysis.locations.unresolved
        && !analysis.locations.hidden
        && !analysis.locations.forced
        && !analysis.indeterminate
}

pub(crate) fn shell_scope(session_id: &str, found: &[Found], analysis: &Analysis) -> ShellScope {
    let layers = scoped_layers(session_id);
    if layers.is_empty() {
        return ShellScope::Inside;
    }
    let mut unplaced = runs_unseen_code(analysis);
    for item in found {
        match item {
            Found::Path(path, _) => match placed(&layers, path) {
                Some(true) => {}
                Some(false) => return ShellScope::Outside,
                None => unplaced = true,
            },
            Found::Outside if only_the_staged_launch(analysis) => {}
            Found::Unresolved(_) | Found::Outside | Found::Link(_) | Found::Pattern(..) => {
                unplaced = true;
            }
            Found::Persistence | Found::Named(..) | Found::NamedRead(..) => {}
        }
    }
    if unplaced {
        ShellScope::Unplaced
    } else {
        ShellScope::Inside
    }
}

pub(crate) fn scope_denial(directory: &str, session_id: &str) -> crate::permission::Decision {
    let message = outside_scope_message();
    audit_refusal(directory, session_id, SCOPE_PERMISSION, &message);
    crate::permission::Decision::Denied(crate::permission::Denial {
        source: crate::permission::DenialSource::BuiltIn,
        permission: String::from(SCOPE_PERMISSION),
        pattern: message,
    })
}

pub(crate) fn outside_scope_message() -> String {
    String::from(
        "This sub-agent may only change files inside its scope, and this command changes a file outside it.",
    )
}
