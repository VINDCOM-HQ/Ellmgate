use super::Spelled;
use crate::capability::analysis::Analysis;
use crate::capability::words::Word;

const CLONE_VALUES: [&str; 14] = [
    "-b",
    "--branch",
    "-o",
    "--origin",
    "--depth",
    "-c",
    "--config",
    "--template",
    "--reference",
    "-j",
    "--jobs",
    "--filter",
    "--separate-git-dir",
    "-u",
];

fn value_of(args: &[Word], flags: &[&str]) -> Option<Word> {
    args.iter().enumerate().find_map(|(index, word)| {
        flags.iter().find_map(|flag| {
            if word.text == *flag {
                return args.get(index + 1).cloned();
            }
            let attached = word.text.strip_prefix(&format!("{flag}=")).or_else(|| {
                word.text
                    .strip_prefix(flag)
                    .filter(|_| flag.len() == 2 && !flag.starts_with("--"))
            })?;
            (!attached.is_empty()).then(|| Word {
                text: attached.to_string(),
                ..word.clone()
            })
        })
    })
}

fn value_ignoring_case(args: &[Word], flag: &str) -> Option<Word> {
    args.iter()
        .position(|word| word.text.eq_ignore_ascii_case(flag))
        .and_then(|at| args.get(at + 1).cloned())
}

fn last_operand(args: &[Word]) -> Option<Word> {
    args.iter()
        .rev()
        .find(|word| !word.text.starts_with('-') && !word.text.contains(':'))
        .cloned()
}

fn flagged(args: &[Word], letters: &str, long: &[&str]) -> bool {
    args.iter().any(|word| {
        long.contains(&word.text.as_str())
            || word
                .text
                .strip_prefix('-')
                .filter(|rest| !rest.starts_with('-'))
                .is_some_and(|cluster| cluster.chars().any(|letter| letters.contains(letter)))
    })
}

fn tar_extracts(args: &[Word]) -> bool {
    args.first()
        .is_some_and(|first| !first.text.starts_with('-') && first.text.contains('x'))
        || flagged(args, "x", &["--extract", "--get"])
}

fn clone_destination(rest: &[Word]) -> Option<Word> {
    let mut operands = Vec::new();
    let mut index = 0;
    while let Some(word) = rest.get(index) {
        index += 1;
        if CLONE_VALUES.contains(&word.text.as_str()) {
            index += 1;
        } else if !word.text.starts_with('-') {
            operands.push(word);
        }
    }
    if let Some(destination) = operands.get(1) {
        return Some((*destination).clone());
    }
    let url = operands.first()?;
    let name = url
        .text
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\', ':'])
        .next()?
        .trim_end_matches(".git")
        .to_string();
    (!name.is_empty()).then(|| Word {
        text: name,
        ..(*url).clone()
    })
}

fn git_zone(args: &[Word]) -> Option<Option<Word>> {
    let texts: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    let position = crate::capability::programs::git_subcommand(&texts)?;
    let rest = &args[position + 1..];
    match texts[position] {
        "clone" => Some(clone_destination(rest)),
        "apply" | "am" => Some(value_of(&args[..position], &["-C"])),
        _ => None,
    }
}

fn destination(args: &[Word]) -> Option<Word> {
    value_of(args, &["-t", "--target-directory"]).or_else(|| last_operand(args))
}

fn zone_of(name: &str, args: &[Word]) -> Option<Option<Word>> {
    match name {
        "tar" | "bsdtar" | "gtar" if tar_extracts(args) => {
            Some(value_of(args, &["-C", "--directory"]))
        }
        "unzip" => Some(value_of(args, &["-d"])),
        "7z" | "7za"
            if args
                .first()
                .is_some_and(|first| matches!(first.text.as_str(), "x" | "e")) =>
        {
            Some(value_of(args, &["-o"]))
        }
        "expand-archive" => Some(value_ignoring_case(args, "-DestinationPath")),
        "patch" => Some(value_of(args, &["-d", "--directory"])),
        "git" => git_zone(args),
        "rsync" if flagged(args, "al", &["--archive", "--links"]) => Some(last_operand(args)),
        "cp" if flagged(
            args,
            "aPdrR",
            &["--archive", "--no-dereference", "--recursive"],
        ) =>
        {
            Some(destination(args))
        }
        "mv" => Some(destination(args)),
        _ => None,
    }
}

pub(in crate::capability) fn record(name: &str, args: &[Word], analysis: &mut Analysis) {
    let Some(zone) = zone_of(name, args) else {
        return;
    };
    let spelled = zone.map_or_else(|| Spelled::plain("."), |word| Spelled::of(&word));
    analysis.link_zone(spelled);
}
