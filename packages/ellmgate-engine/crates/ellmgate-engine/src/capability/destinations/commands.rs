use super::copies::side_files;
use super::flags::options;
use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{Reach, Spelled};
use crate::capability::words::Word;

pub(in crate::capability) fn permission(name: &str, args: &[Word], analysis: &mut Analysis) {
    let found = options(args, "", &["reference", "from"]);
    let recursive = found.has(&['R'], &["recursive"]);
    let mode_first =
        matches!(name, "chmod" | "chown" | "chgrp") && found.value(&[], &["reference"]).is_none();
    let reach = if recursive { Reach::Fill } else { Reach::Write };
    found
        .operands
        .iter()
        .skip(usize::from(mode_first))
        .for_each(|word| analysis.locate_word(word, reach.clone()));
}

pub(super) const FIND_WRITERS: [&str; 8] = [
    "rm", "mv", "cp", "shred", "unlink", "chmod", "chown", "truncate",
];

pub(in crate::capability) fn find(args: &[Word], analysis: &mut Analysis) {
    let writes = args.iter().enumerate().any(|(at, word)| {
        word.text == "-delete"
            || (matches!(word.text.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir")
                && args
                    .get(at + 1)
                    .is_some_and(|next| FIND_WRITERS.contains(&next.text.as_str())))
    });
    if !writes {
        return;
    }
    let roots: Vec<&Word> = args
        .iter()
        .take_while(|word| !word.text.starts_with(['-', '(', '!']))
        .collect();
    if roots.is_empty() {
        analysis.locate(Spelled::plain("."), Reach::Fill);
    }
    roots
        .into_iter()
        .for_each(|root| analysis.locate_word(root, Reach::Fill));
}

pub(in crate::capability) fn fsutil(args: &[Word], analysis: &mut Analysis) {
    if let [verb, action, name, target, ..] = args
        && verb.lower() == "hardlink"
        && action.lower() == "create"
    {
        analysis.write(name);
        analysis.locate_word(target, Reach::Link);
    }
}

pub(super) const XARGS_WRITERS: [&str; 16] = [
    "rm", "mv", "cp", "touch", "tee", "chmod", "chown", "ln", "install", "truncate", "shred",
    "unlink", "rmdir", "mkdir", "dd", "sed",
];

pub(in crate::capability) fn hidden_code(words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    let name = first
        .text
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    match name {
        "powershell" | "pwsh" => encoded(&words[1..], analysis),
        "xargs" | "parallel" => xargs(&words[1..], analysis),
        _ => {}
    }
}

pub(in crate::capability) fn curl(args: &[Word], analysis: &mut Analysis) {
    let found = options(
        args,
        "oHdFuXAebcxTmwKErzYyQD",
        &[
            "output",
            "header",
            "data",
            "form",
            "user",
            "request",
            "user-agent",
            "referer",
            "cookie",
            "cookie-jar",
            "proxy",
            "upload-file",
            "max-time",
            "write-out",
            "config",
            "output-dir",
            "dump-header",
            "trace",
            "trace-ascii",
            "stderr",
        ],
    );
    side_files(&found, analysis);
    if let Some(output) = found.value(&['o'], &["output"]) {
        analysis.locate_word(output, Reach::Write);
    }
    if let Some(folder) = found.value(&[], &["output-dir"]) {
        analysis.locate_word(folder, Reach::Fill);
    }
    if found.value(&['K'], &["config"]).is_some() {
        analysis.target_unresolved();
    }
}

pub(in crate::capability) fn wget(args: &[Word], analysis: &mut Analysis) {
    let found = options(
        args,
        "OPaoeUTtwQlARDIX",
        &[
            "output-document",
            "directory-prefix",
            "append-output",
            "output-file",
            "execute",
            "save-cookies",
            "input-file",
        ],
    );
    side_files(&found, analysis);
    if let Some(document) = found
        .value(&['O'], &["output-document"])
        .filter(|word| word.text != "-")
    {
        analysis.locate_word(document, Reach::Write);
    }
    if let Some(folder) = found.value(&['P'], &["directory-prefix"]) {
        analysis.locate_word(folder, Reach::Fill);
    }
    for log in [
        found.value(&['a'], &["append-output"]),
        found.value(&['o'], &["output-file"]),
    ]
    .into_iter()
    .flatten()
    {
        analysis.locate_word(log, Reach::Write);
    }
    if found.value(&['e'], &["execute"]).is_some() {
        analysis.target_unresolved();
    }
}

pub(super) fn prefixed(args: &[Word], short: &[char], long: &[&str], analysis: &mut Analysis) {
    let letters: String = short.iter().collect();
    let found = options(args, &letters, long);
    for (name, value) in &found.values {
        let wanted = short.iter().any(|c| name == &format!("-{c}"))
            || long.iter().any(|flag| name == &format!("--{flag}"));
        if wanted {
            analysis.locate_word(value, Reach::Fill);
        }
    }
}

pub(in crate::capability) fn xargs(args: &[Word], analysis: &mut Analysis) {
    let runs_writer = args.iter().any(|word| {
        let name = word.text.rsplit(['/', '\\']).next().unwrap_or_default();
        XARGS_WRITERS.contains(&name)
    });
    if runs_writer && !analysis.listing_feed.is_empty() {
        analysis.fill_listed();
    } else if runs_writer {
        analysis.target_unresolved();
    }
}

pub(in crate::capability) fn encoded(args: &[Word], analysis: &mut Analysis) {
    let hidden = args.iter().any(|word| {
        let lower = word.lower();
        lower.starts_with("-e") && !lower.starts_with("-ex") && lower.len() > 1
    });
    if hidden {
        analysis.target_unresolved();
    }
}

pub(in crate::capability) fn patch(args: &[Word], analysis: &mut Analysis) {
    let found = options(
        args,
        "BDdFgiopVrYz",
        &[
            "prefix",
            "basename-prefix",
            "suffix",
            "ifdef",
            "directory",
            "fuzz",
            "get",
            "input",
            "output",
            "strip",
            "version-control",
            "reject-file",
        ],
    );
    let elsewhere = found.has(&['B'], &["prefix"]);
    if elsewhere {
        analysis.write_unknown();
        return;
    }
    analysis.writes_placed();
    match found.value(&['d'], &["directory"]) {
        Some(folder) => analysis.locate_word(folder, Reach::Fill),
        None => analysis.locate(Spelled::plain("."), Reach::Fill),
    }
    for written in [
        found.value(&['o'], &["output"]),
        found.value(&['r'], &["reject-file"]),
        found.operands.first(),
    ]
    .into_iter()
    .flatten()
    {
        analysis.locate_word(written, Reach::Write);
    }
}
