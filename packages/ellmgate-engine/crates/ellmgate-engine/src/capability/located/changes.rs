use super::grammar::program;
use super::{Hop, Spelled};
use crate::capability::analysis::Analysis;
use crate::capability::words::{Simple, Word};

const LOCATION_BUILTINS: [&str; 4] = ["cd", "chdir", "pushd", "popd"];
const POWERSHELL_LOCATIONS: [&str; 9] = [
    "set-location",
    "sl",
    "cd",
    "chdir",
    "push-location",
    "pushd",
    "pop-location",
    "popd",
    "pwd",
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Blocks {
    pub loops: u32,
    pub branches: u32,
    pub braces: u32,
    pub structured: bool,
}

#[derive(Clone, Copy)]
struct Context {
    unknown: bool,
    guarded: bool,
}

fn hop(target: Option<&Word>, context: Context) -> Hop {
    let Some(target) = target.filter(|_| !context.unknown) else {
        return Hop::Unknown;
    };
    let text = target.text.as_str();
    if text.starts_with('(') {
        return Hop::Unknown;
    }
    let stack_move = text.starts_with(['+', '-']) && text[1..].chars().all(|c| c.is_ascii_digit());
    if context.unknown || text.is_empty() || text == "-" || stack_move {
        return Hop::Unknown;
    }
    if context.guarded {
        Hop::Maybe(Spelled::of(target))
    } else {
        Hop::To(Spelled::of(target))
    }
}

fn adjust(count: u32, opens: bool, closes: bool) -> u32 {
    if opens {
        count.saturating_add(1)
    } else if closes {
        count.saturating_sub(1)
    } else {
        count
    }
}

pub(in crate::capability) fn track_posix_blocks(simple: &Simple, blocks: &mut Blocks) {
    for word in simple.words.iter().filter(|word| !word.quoted) {
        let text = word.text.as_str();
        blocks.loops = adjust(
            blocks.loops,
            matches!(
                text,
                "while" | "until" | "for" | "select" | "case" | "function"
            ) || (text.ends_with("()") && text.len() > 2),
            matches!(text, "done" | "esac"),
        );
        blocks.branches = adjust(blocks.branches, text == "if", text == "fi");
        blocks.braces = adjust(blocks.braces, text == "{", text == "}");
    }
}

fn posix_context(simple: &Simple, blocks: &Blocks) -> Context {
    Context {
        unknown: simple.scoped() || blocks.loops > 0 || blocks.braces > 0,
        guarded: simple.conditional || blocks.branches > 0,
    }
}

pub(in crate::capability) fn posix(
    simple: &Simple,
    words: &[Word],
    blocks: &Blocks,
    analysis: &mut Analysis,
) {
    let Some(first) = words.first().filter(|word| !word.quoted) else {
        return;
    };
    let name = first.text.as_str();
    if name == "env"
        && words
            .iter()
            .any(|word| word.text == "-C" || word.text.starts_with("--chdir"))
    {
        analysis.move_to(Hop::Unknown);
        return;
    }
    if !LOCATION_BUILTINS.contains(&name) {
        return;
    }
    let target = words[1..]
        .iter()
        .find(|word| !(word.text.starts_with('-') && word.text.len() == 2 && !word.quoted));
    let target = if name == "popd" { None } else { target };
    analysis.move_to(hop(target, posix_context(simple, blocks)));
}

fn powershell_target(args: &[Word]) -> Option<&Word> {
    let named = args.iter().position(|word| {
        let lower = word.text.to_ascii_lowercase();
        !word.quoted && (lower.starts_with("-p") || lower.starts_with("-l"))
    });
    match named {
        Some(at) => args.get(at + 1),
        None => args
            .iter()
            .find(|word| word.quoted || !word.text.starts_with('-')),
    }
}

pub(in crate::capability) fn powershell(simple: &Simple, blocks: &Blocks, analysis: &mut Analysis) {
    let Some(first) = simple.words.first().filter(|word| !word.quoted) else {
        return;
    };
    let cmdlet = program(first);
    if !POWERSHELL_LOCATIONS.contains(&cmdlet.as_str()) || cmdlet == "pwd" {
        return;
    }
    let context = Context {
        unknown: blocks.structured || simple.scoped(),
        guarded: simple.conditional,
    };
    let args = &simple.words[1..];
    let target = if matches!(cmdlet.as_str(), "pop-location" | "popd") {
        None
    } else {
        powershell_target(args)
    };
    analysis.move_to(hop(target, context));
}

pub(in crate::capability) fn cmd(words: &[Word], blocks: &Blocks, analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    let name = program(first);
    let args = &words[1..];
    if args.is_empty() && name.len() == 2 && name.ends_with(':') {
        analysis.move_to(Hop::Unknown);
        return;
    }
    if !LOCATION_BUILTINS.contains(&name.as_str()) {
        return;
    }
    let target = args
        .iter()
        .find(|word| !word.text.eq_ignore_ascii_case("/d"))
        .filter(|_| name != "popd");
    let context = Context {
        unknown: blocks.structured,
        guarded: false,
    };
    if target.is_some() || !matches!(name.as_str(), "cd" | "chdir") {
        analysis.move_to(hop(target, context));
    }
}
