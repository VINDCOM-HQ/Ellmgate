use super::analysis::{Analysis, Dialect};
use super::controls_contract::Program;
use super::words::Word;

pub(super) const PAGER_RULE: &str = "pager_no_commands";
pub(super) const XARGS_RULE: &str = "runs_listed_read_command";
pub(super) const FOR_RULE: &str = "for_body_read_only";

fn pager(program: &Program, operands: &[&Word]) -> Result<(), String> {
    match operands.iter().find(|word| word.text.starts_with('+')) {
        Some(word) => Err(format!("{} {} runs a command", program.name, word.text)),
        None => Ok(()),
    }
}

fn nested(dialect: Dialect, words: &[Word]) -> Result<(), String> {
    if words.is_empty() {
        return Ok(());
    }
    let mut inner = Analysis::default();
    super::readonly::check(dialect, words, &mut inner);
    match inner.read_only_refusals.into_iter().next() {
        Some(reason) => Err(reason),
        None => Ok(()),
    }
}

fn runs_listed(args: &[Word], operands: &[&Word]) -> Result<(), String> {
    let start = args.len().saturating_sub(operands.len());
    nested(Dialect::Posix, &args[start..])
}

fn for_body(args: &[Word]) -> Result<(), String> {
    let set = args.iter().find(|word| word.text.starts_with('('));
    let runs = set.is_some_and(|set| {
        set.text
            .trim_start_matches('(')
            .trim_start()
            .starts_with(['\'', '`'])
    });
    if runs {
        return Err(String::from("for runs a command for its list"));
    }
    let Some(position) = args.iter().position(|word| word.lower() == "do") else {
        return Err(String::from("for has no body"));
    };
    nested(Dialect::Cmd, &args[position + 1..])
}

pub(super) fn rule(
    program: &Program,
    rule: &str,
    args: &[Word],
    operands: &[&Word],
) -> Option<Result<(), String>> {
    Some(match rule {
        PAGER_RULE => pager(program, operands),
        XARGS_RULE => runs_listed(args, operands),
        FOR_RULE => for_body(args),
        _ => return None,
    })
}
