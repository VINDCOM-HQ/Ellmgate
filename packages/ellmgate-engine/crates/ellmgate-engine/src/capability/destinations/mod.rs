use super::analysis::Analysis;
use super::analysis::located::Reach;
use super::words::Word;

mod archives;
mod commands;
pub(in crate::capability) mod compilers;
mod copies;
mod flags;
mod gnu_options;
pub(in crate::capability) mod persistence;

use archives::extraction;
pub(super) use commands::hidden_code;
use commands::{curl, find, fsutil, patch, permission, prefixed, wget, xargs};
use copies::{copy_like, link, rsync};
pub(super) use copies::{powershell_copy, windows_copy};

pub(super) fn record(name: &str, args: &[Word], analysis: &mut Analysis) {
    if persistence::installs(name, args) {
        analysis.installs_persistence();
    }
    super::credentials::record(name, args, analysis);
    match name {
        "cp" => copy_like(args, false, &gnu_options::CP, analysis),
        "ditto" => copy_like(args, false, &gnu_options::DITTO, analysis),
        "mv" => copy_like(args, true, &gnu_options::MV, analysis),
        "install" if !args.iter().any(|word| word.text == "-d") => {
            copy_like(args, false, &gnu_options::INSTALL, analysis)
        }
        "ln" | "link" => link(args, analysis),
        "rsync" | "scp" => rsync(args, analysis),
        "tar" | "bsdtar" | "gtar" | "unzip" | "7z" | "7za" => extraction(name, args, analysis),
        "chmod" | "chown" | "chgrp" | "chattr" | "chflags" | "setfacl" | "setfattr" | "chcon" => {
            permission(name, args, analysis)
        }
        "find" => find(args, analysis),
        "fsutil" => fsutil(args, analysis),
        "patch" => patch(args, analysis),
        "xargs" | "parallel" => xargs(args, analysis),
        "curl" => curl(args, analysis),
        "wget" => wget(args, analysis),
        "npm" | "pnpm" | "yarn" | "bun" => {
            prefixed(args, &[], &["prefix", "cwd", "dir", "global-dir"], analysis)
        }
        "pip" | "pip3" | "uv" => prefixed(args, &['t'], &["target", "prefix", "root"], analysis),
        "cargo" | "go" | "gem" => prefixed(args, &[], &["root", "install-dir", "bindir"], analysis),
        "xcopy" | "robocopy" => {
            let operands: Vec<&Word> = args
                .iter()
                .filter(|word| !word.text.starts_with('/'))
                .collect();
            if let Some(dest) = operands.get(1) {
                analysis.locate_word(dest, Reach::Fill);
            }
            let moving = args
                .iter()
                .any(|word| matches!(word.lower().as_str(), "/mov" | "/move"));
            if let (true, Some(source)) = (moving, operands.first()) {
                analysis.locate_word(source, Reach::Remove);
            }
        }
        "git" => persistence::git(args, analysis),
        _ => {}
    }
}
