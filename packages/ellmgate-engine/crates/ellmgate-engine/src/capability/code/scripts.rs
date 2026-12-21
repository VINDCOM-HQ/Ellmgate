use crate::capability::analysis::{Analysis, Dialect, Scope};
use crate::capability::classes::ExecClass;
use crate::capability::known;
use crate::capability::words::{Word, is_path_like};

fn script_like(first: &Word, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    if crate::capability::analysis::environment_setup(&first.text) {
        return true;
    }
    let Some(dialect) = Dialect::of_script(&first.text) else {
        return false;
    };
    crate::capability::credentials::record(&first.text, args, analysis);
    analysis.absorb_for(&first.text, scope.script(&first.text, Some(dialect)));
    true
}

pub(in crate::capability) fn script_program(
    first: &Word,
    name: &str,
    args: &[Word],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) -> bool {
    if script_like(first, args, scope, analysis) {
        return true;
    }
    if !is_path_like(&first.text) || scope.surroundings.script(&first.text).is_none() {
        return false;
    }
    analysis.absorb_for(&first.text, scope.optional_script(&first.text));
    let words: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    if known::runner_class(name, &words).is_some() {
        analysis.class(ExecClass::ProjectRunner);
    }
    true
}

fn unchecked(name: &str, args: &[Word], path: Option<&str>, analysis: &mut Analysis) {
    if !crate::capability::credentials::is_tool(name) {
        analysis.opaque_arguments(args);
    }
    analysis.unchecked_program(name, path, ExecClass::Unknown);
}

pub(in crate::capability) fn unknown_program(
    first: &Word,
    call: (&str, &[Word]),
    path: Option<&str>,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let (name, args) = call;
    if is_path_like(&first.text) {
        analysis.absorb_for(&first.text, scope.optional_script(&first.text));
        return;
    }
    unchecked(name, args, path, analysis);
}
