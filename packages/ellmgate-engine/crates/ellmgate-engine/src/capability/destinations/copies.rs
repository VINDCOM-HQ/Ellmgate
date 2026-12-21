use super::flags::{Options, options, with_text};
use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{Reach, Spelled};
use crate::capability::words::Word;

pub(in crate::capability) fn copy(
    analysis: &mut Analysis,
    sources: &[Word],
    dest: Option<&Word>,
    shape: (bool, bool, bool),
) {
    let (into, recursive, moving) = shape;
    if moving {
        sources
            .iter()
            .for_each(|source| analysis.locate_word(source, Reach::Remove));
    }
    let Some(dest) = dest else {
        return;
    };
    let reach = Reach::Dest {
        fill: recursive || moving,
        into: into || sources.len() > 1,
        sources: sources.iter().map(Spelled::of).collect(),
    };
    analysis.locate(Spelled::of(dest), reach);
}

pub(super) fn known_options(
    args: &[Word],
    spec: &super::gnu_options::Spec,
    analysis: &mut Analysis,
) -> Vec<Word> {
    super::gnu_options::normalise(args, spec).unwrap_or_else(|| {
        analysis.outside_grammar();
        analysis.target_unresolved();
        args.to_vec()
    })
}

pub(super) fn copy_flags(found: &Options, analysis: &mut Analysis) {
    if found.has(&[], &["parents"]) {
        analysis.outside_grammar();
        analysis.target_unresolved();
    }
    if found.has(&['l'], &["link"]) {
        found
            .operands
            .iter()
            .rev()
            .skip(1)
            .for_each(|source| analysis.locate_word(source, Reach::Link));
    }
}

pub(super) fn copy_like(
    args: &[Word],
    moving: bool,
    spec: &super::gnu_options::Spec,
    analysis: &mut Analysis,
) {
    let normalised = known_options(args, spec, analysis);
    let args = normalised.as_slice();
    let found = options(
        args,
        "tSmog",
        &["target-directory", "suffix", "mode", "owner", "group"],
    );
    copy_flags(&found, analysis);
    let recursive = found.has(&['r', 'R', 'a'], &["recursive", "archive"]);
    if let Some(directory) = found.value(&['t'], &["target-directory"]).cloned() {
        copy(
            analysis,
            &found.operands,
            Some(&directory),
            (true, recursive, moving),
        );
        return;
    }
    let whole = found.has(&['T'], &["no-target-directory"]);
    let (dest, sources) = match found.operands.split_last() {
        Some((dest, sources)) => (Some(dest.clone()), sources.to_vec()),
        None => (None, Vec::new()),
    };
    let shape = (false, recursive, moving);
    if whole {
        let reach = Reach::Dest {
            fill: recursive || moving,
            into: false,
            sources: Vec::new(),
        };
        if let Some(dest) = dest {
            analysis.locate(Spelled::of(&dest), reach);
        }
        return;
    }
    copy(analysis, &sources, dest.as_ref(), shape);
}

pub(in crate::capability) fn link(args: &[Word], analysis: &mut Analysis) {
    let normalised = known_options(args, &super::gnu_options::LN, analysis);
    let args = normalised.as_slice();
    let found = options(args, "tS", &["target-directory", "suffix"]);
    let targets: Vec<Word> = match (
        found.value(&['t'], &["target-directory"]),
        found.operands.len(),
    ) {
        (Some(_), _) | (None, 1) => found.operands.clone(),
        (None, 0) => Vec::new(),
        (None, count) => found.operands[..count - 1].to_vec(),
    };
    targets
        .iter()
        .for_each(|target| analysis.locate_word(target, Reach::Link));
    let dest = match found.value(&['t'], &["target-directory"]) {
        Some(directory) => Some(directory.clone()),
        None if found.operands.len() == 1 => Some(with_text(&found.operands[0], ".")),
        None => found.operands.last().cloned(),
    };
    let into = found.value(&['t'], &["target-directory"]).is_some() || found.operands.len() == 1;
    copy(analysis, &targets, dest.as_ref(), (into, false, false));
}

pub(in crate::capability) fn remote(text: &str) -> bool {
    text.find(':')
        .is_some_and(|at| at != 1 && !text[..at].contains(['/', '\\']))
}

pub(super) const SIDE_FOLDERS: [&str; 4] = ["--backup-dir", "--partial-dir", "--temp-dir", "-T"];
pub(super) const SIDE_FILES: [&str; 11] = [
    "--log-file",
    "--write-batch",
    "--only-write-batch",
    "-c",
    "--cookie-jar",
    "-D",
    "--dump-header",
    "--trace",
    "--trace-ascii",
    "--save-cookies",
    "--stderr",
];

pub(super) fn side_files(found: &Options, analysis: &mut Analysis) {
    for (name, value) in &found.values {
        if SIDE_FOLDERS.contains(&name.as_str()) {
            analysis.locate_word(value, Reach::Fill);
        } else if SIDE_FILES.contains(&name.as_str()) {
            analysis.locate_word(value, Reach::Write);
        }
    }
}

pub(in crate::capability) fn rsync(args: &[Word], analysis: &mut Analysis) {
    let found = options(
        args,
        "efTB",
        &[
            "rsh",
            "filter",
            "exclude",
            "include",
            "temp-dir",
            "partial-dir",
            "backup-dir",
            "rsync-path",
            "log-file",
            "write-batch",
            "only-write-batch",
        ],
    );
    side_files(&found, analysis);
    let recursive = found.has(&['a', 'r'], &["archive", "recursive"]);
    let moving = found.has(&[], &["remove-source-files"]);
    if let Some(linked) = found.value(&[], &["link-dest"]) {
        analysis.locate_word(linked, Reach::Link);
    }
    if let Some((dest, sources)) = found.operands.split_last()
        && !remote(&dest.text)
    {
        copy(analysis, sources, Some(dest), (false, recursive, moving));
    }
}

pub(in crate::capability) fn windows_copy(name: &str, args: &[Word], analysis: &mut Analysis) {
    let operands: Vec<Word> = args
        .iter()
        .filter(|word| !word.text.starts_with('/'))
        .flat_map(|word| {
            word.text
                .split('+')
                .map(|part| with_text(word, part))
                .collect::<Vec<_>>()
        })
        .collect();
    let moving = name == "move";
    match operands.split_last() {
        Some((dest, sources)) if !sources.is_empty() => {
            copy(analysis, sources, Some(dest), (false, moving, moving));
        }
        Some((only, _)) => {
            copy(
                analysis,
                std::slice::from_ref(only),
                Some(&with_text(only, ".")),
                (true, moving, moving),
            );
        }
        None => {}
    }
}

pub(in crate::capability) fn powershell_copy(
    sources: &[Word],
    dest: Option<&Word>,
    recursive: bool,
    moving: bool,
    analysis: &mut Analysis,
) {
    let dest = dest.cloned().unwrap_or_else(|| Word::literal("."));
    copy(
        analysis,
        sources,
        Some(&dest),
        (false, recursive || moving, moving),
    );
}
