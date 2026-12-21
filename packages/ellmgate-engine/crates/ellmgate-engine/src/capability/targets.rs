use super::analysis::Analysis;
use super::words::Word;

fn windows_switch(text: &str) -> bool {
    text.strip_prefix('/').is_some_and(|rest| {
        !rest.is_empty()
            && rest.len() <= 2
            && rest
                .chars()
                .all(|character| character.is_ascii_alphabetic() || character == '?')
    })
}

fn positionals<'a>(args: &'a [Word], value_flags: &[&str]) -> Vec<&'a Word> {
    let mut found = Vec::new();
    let mut index = 0;
    let mut options_done = false;
    while index < args.len() {
        let word = &args[index];
        if !options_done && !word.quoted && word.text == "--" {
            options_done = true;
        } else if !options_done && word.is_flag() {
            if value_flags.contains(&word.text.as_str()) {
                index += 1;
            }
        } else if !windows_switch(&word.text) {
            found.push(word);
        }
        index += 1;
    }
    found
}

fn short_flag(args: &[Word], letters: &[char], long: &[&str]) -> bool {
    args.iter().any(|word| {
        let text = word.text.as_str();
        long.contains(&text)
            || (text.starts_with('-')
                && !text.starts_with("--")
                && text[1..]
                    .chars()
                    .any(|character| letters.contains(&character)))
    })
}

fn value_after<'a>(args: &'a [Word], flags: &[&str]) -> Option<&'a Word> {
    args.iter()
        .position(|word| flags.contains(&word.text.as_str()))
        .and_then(|position| args.get(position + 1))
}

fn attached_value(args: &[Word], prefix: &str) -> Option<Word> {
    args.iter().find_map(|word| {
        word.text.strip_prefix(prefix).map(|value| Word {
            text: value.to_string(),
            dynamic: word.dynamic,
            quoted: word.quoted,
            split: word.split,
        })
    })
}

fn write_last(args: &[Word], analysis: &mut Analysis, value_flags: &[&str]) {
    let found = positionals(args, value_flags);
    match found.as_slice() {
        [] => analysis.write_unknown(),
        [only] => analysis.write(only),
        [.., last] => analysis.write(last),
    }
}

fn write_each(args: &[Word], analysis: &mut Analysis, value_flags: &[&str]) {
    let found = positionals(args, value_flags);
    if found.is_empty() {
        analysis.write_unknown();
    }
    found.into_iter().for_each(|word| analysis.write(word));
}

fn delete_each(args: &[Word], analysis: &mut Analysis) {
    let recursive = short_flag(args, &['r', 'R'], &["--recursive"]);
    let force = short_flag(args, &['f'], &["--force"]);
    positionals(args, &[])
        .into_iter()
        .for_each(|word| analysis.delete(word, recursive, force));
}

fn windows_delete(args: &[Word], analysis: &mut Analysis) {
    let lower: Vec<String> = args.iter().map(Word::lower).collect();
    let recursive = lower.iter().any(|word| word == "/s");
    let force = lower.iter().any(|word| word == "/q" || word == "/f");
    args.iter()
        .filter(|word| !word.text.starts_with('/') || word.text.len() > 3)
        .for_each(|word| analysis.delete(word, recursive, force));
}

const CURL_VALUE_FLAGS: &[&str] = &[
    "-o",
    "--output",
    "-H",
    "--header",
    "-d",
    "--data",
    "--data-raw",
    "--data-binary",
    "--data-urlencode",
    "-F",
    "--form",
    "-u",
    "--user",
    "-X",
    "--request",
    "-A",
    "--user-agent",
    "-e",
    "--referer",
    "-b",
    "--cookie",
    "-c",
    "--cookie-jar",
    "-x",
    "--proxy",
    "-T",
    "--upload-file",
    "-m",
    "--max-time",
    "--connect-timeout",
    "-w",
    "--write-out",
    "-K",
    "--config",
    "-E",
    "--cert",
    "--key",
    "--cacert",
    "-r",
    "--range",
    "--retry",
    "-Y",
    "-y",
    "--resolve",
    "--connect-to",
    "-U",
    "--proxy-user",
];

const WGET_VALUE_FLAGS: &[&str] = &[
    "-O",
    "--output-document",
    "-o",
    "--output-file",
    "-a",
    "--append-output",
    "-P",
    "--directory-prefix",
    "-U",
    "--user-agent",
    "--header",
    "-t",
    "--tries",
    "-T",
    "--timeout",
    "-w",
    "--wait",
    "-e",
    "--execute",
    "-i",
    "--input-file",
    "-Q",
    "--quota",
    "--user",
    "--password",
    "--post-data",
    "--post-file",
    "-l",
    "--level",
    "-A",
    "-R",
    "-D",
    "--domains",
];

fn network_each(args: &[Word], analysis: &mut Analysis, value_flags: &[&str]) {
    positionals(args, value_flags).into_iter().for_each(|word| {
        if word.dynamic {
            analysis.network(None);
        } else {
            analysis.network(Some(&word.text));
        }
    });
}

pub(super) fn record_windows_delete(args: &[Word], analysis: &mut Analysis) {
    windows_delete(args, analysis);
}

pub(super) fn record(name: &str, args: &[Word], analysis: &mut Analysis) {
    super::destinations::record(name, args, analysis);
    match name {
        "rm" | "unlink" | "srm" | "trash" | "trash-put" | "shred" | "wipe" => {
            delete_each(args, analysis)
        }
        "rmdir" => positionals(args, &[])
            .into_iter()
            .for_each(|word| analysis.delete(word, false, false)),
        "cp" | "mv" | "install" | "ln" | "link" | "ditto" | "rsync" | "scp" => write_last(
            args,
            analysis,
            &["-t", "--target-directory", "-m", "--mode", "-o", "-g", "-e"],
        ),
        "xcopy" | "robocopy" => match positionals(args, &[]).get(1) {
            Some(target) => analysis.write(target),
            None => analysis.write_unknown(),
        },
        "touch" | "mkdir" | "mkfifo" | "tee" => {
            write_each(args, analysis, &["-m", "--mode", "-d", "-t", "-r"])
        }
        "truncate" | "fallocate" | "mkfile" => write_last(
            args,
            analysis,
            &["-s", "--size", "-l", "--length", "-o", "--offset"],
        ),
        "dd" => {
            if let Some(target) = attached_value(args, "of=") {
                analysis.write(&target);
            }
        }
        "curl" => {
            network_each(args, analysis, CURL_VALUE_FLAGS);
            curl_output(args, analysis);
        }
        "wget" => {
            network_each(args, analysis, WGET_VALUE_FLAGS);
            wget_output(args, analysis);
        }
        _ => record_more(name, args, analysis),
    }
}

fn curl_output(args: &[Word], analysis: &mut Analysis) {
    match value_after(args, &["-o", "--output"])
        .cloned()
        .or_else(|| attached_value(args, "--output="))
    {
        Some(target) => analysis.write(&target),
        None if args
            .iter()
            .any(|word| matches!(word.text.as_str(), "-O" | "--remote-name" | "-J")) =>
        {
            analysis.write_into_cwd()
        }
        None => {}
    }
}

fn wget_output(args: &[Word], analysis: &mut Analysis) {
    match value_after(args, &["-O", "--output-document"]) {
        Some(target) if target.text == "-" => {}
        Some(target) => analysis.write(target),
        None => analysis.write_into_cwd(),
    }
}

const OPENSSL_OUTPUTS: [&str; 2] = ["-out", "-keyout"];

fn openssl_outputs(args: &[Word], analysis: &mut Analysis) {
    args.windows(2)
        .filter(|pair| OPENSSL_OUTPUTS.contains(&pair[0].text.as_str()))
        .for_each(|pair| analysis.write(&pair[1]));
}

fn record_more(name: &str, args: &[Word], analysis: &mut Analysis) {
    match name {
        "openssl" => openssl_outputs(args, analysis),
        "perl" | "ruby" => {
            if analysis
                .capabilities
                .contains(&super::Capability::FileWrite)
            {
                positionals(args, &["-e", "-E"])
                    .into_iter()
                    .for_each(|word| analysis.write(word));
            }
        }
        "tar" | "bsdtar" | "gtar" | "unzip" | "7z" | "7za" => {}
        "gzip" | "gunzip" | "bzip2" | "bunzip2" | "xz" | "unxz" | "zstd" | "unzstd" | "zip" => {
            if analysis
                .capabilities
                .contains(&super::Capability::FileWrite)
            {
                positionals(args, &["-S", "--suffix"])
                    .into_iter()
                    .for_each(|word| analysis.write(word));
            }
        }
        "split" | "csplit" | "cpio" | "expand" | "replace" => {
            if analysis
                .capabilities
                .contains(&super::Capability::FileWrite)
            {
                analysis.write_unknown();
            }
        }
        _ => {}
    }
}
