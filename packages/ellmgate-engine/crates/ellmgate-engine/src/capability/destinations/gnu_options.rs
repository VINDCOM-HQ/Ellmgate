use crate::capability::words::Word;

pub(in crate::capability) struct Spec {
    short: &'static str,
    short_values: &'static str,
    long: &'static [&'static str],
    long_values: &'static [&'static str],
}

pub(super) const CP: Spec = Spec {
    short: "abdfHilLnPpRrsStTuvxZ",
    short_values: "St",
    long: &[
        "archive",
        "attributes-only",
        "backup",
        "copy-contents",
        "debug",
        "dereference",
        "force",
        "interactive",
        "link",
        "no-dereference",
        "no-clobber",
        "no-preserve",
        "preserve",
        "parents",
        "recursive",
        "reflink",
        "remove-destination",
        "sparse",
        "strip-trailing-slashes",
        "symbolic-link",
        "suffix",
        "target-directory",
        "no-target-directory",
        "update",
        "verbose",
        "one-file-system",
        "context",
        "keep-directory-symlink",
        "help",
        "version",
    ],
    long_values: &["suffix", "target-directory"],
};

pub(super) const MV: Spec = Spec {
    short: "bfinStTuvZ",
    short_values: "St",
    long: &[
        "backup",
        "debug",
        "exchange",
        "force",
        "interactive",
        "no-clobber",
        "no-copy",
        "strip-trailing-slashes",
        "suffix",
        "target-directory",
        "no-target-directory",
        "update",
        "verbose",
        "context",
        "help",
        "version",
    ],
    long_values: &["suffix", "target-directory"],
};

pub(super) const INSTALL: Spec = Spec {
    short: "bcCdDgmopsStTvZ",
    short_values: "gmoSt",
    long: &[
        "backup",
        "compare",
        "debug",
        "directory",
        "group",
        "mode",
        "owner",
        "preserve-timestamps",
        "strip",
        "strip-program",
        "suffix",
        "target-directory",
        "no-target-directory",
        "verbose",
        "preserve-context",
        "context",
        "help",
        "version",
    ],
    long_values: &[
        "group",
        "mode",
        "owner",
        "strip-program",
        "suffix",
        "target-directory",
    ],
};

pub(super) const DITTO: Spec = Spec {
    short: "cxkVvX",
    short_values: "",
    long: &[
        "rsrc",
        "norsrc",
        "extattr",
        "noextattr",
        "qtn",
        "noqtn",
        "acl",
        "noacl",
        "keepParent",
        "sequesterRsrc",
        "zlibCompressionLevel",
        "arch",
        "bom",
        "hfsCompression",
        "nohfsCompression",
        "preserveHFSCompression",
        "nopreserveHFSCompression",
        "clone",
        "noclone",
    ],
    long_values: &["zlibCompressionLevel", "arch", "bom"],
};

pub(super) const LN: Spec = Spec {
    short: "bdfFiLnPrsStTv",
    short_values: "St",
    long: &[
        "backup",
        "directory",
        "force",
        "interactive",
        "logical",
        "no-dereference",
        "physical",
        "relative",
        "symbolic",
        "suffix",
        "target-directory",
        "no-target-directory",
        "verbose",
        "help",
        "version",
    ],
    long_values: &["suffix", "target-directory"],
};

fn full_name(spec: &Spec, given: &str) -> Option<&'static str> {
    if let Some(exact) = spec.long.iter().find(|name| **name == given) {
        return Some(exact);
    }
    let mut candidates = spec.long.iter().filter(|name| name.starts_with(given));
    let first = candidates.next()?;
    candidates.next().is_none().then_some(*first)
}

fn short_cluster(spec: &Spec, letters: &str) -> Option<bool> {
    for (at, letter) in letters.char_indices() {
        if !spec.short.contains(letter) {
            return None;
        }
        if spec.short_values.contains(letter) {
            return Some(at + letter.len_utf8() == letters.len());
        }
    }
    Some(false)
}

pub(in crate::capability) fn normalise(args: &[Word], spec: &Spec) -> Option<Vec<Word>> {
    let mut out = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let word = &args[index];
        index += 1;
        let text = word.text.as_str();
        if text == "--" {
            out.extend(args[index - 1..].iter().cloned());
            return Some(out);
        }
        if let Some(long) = text.strip_prefix("--") {
            let (given, value) = match long.split_once('=') {
                Some((given, value)) => (given, Some(value)),
                None => (long, None),
            };
            let name = full_name(spec, given)?;
            let text =
                value.map_or_else(|| format!("--{name}"), |value| format!("--{name}={value}"));
            out.push(Word {
                text,
                ..word.clone()
            });
            if value.is_none() && spec.long_values.contains(&name) {
                out.extend(args.get(index).cloned());
                index += 1;
            }
            continue;
        }
        if text.len() > 1 && text.starts_with('-') && !word.quoted {
            let takes_next = short_cluster(spec, &text[1..])?;
            out.push(word.clone());
            if takes_next {
                out.extend(args.get(index).cloned());
                index += 1;
            }
            continue;
        }
        out.push(word.clone());
    }
    Some(out)
}
