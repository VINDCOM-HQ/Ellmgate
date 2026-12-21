use super::git_config::{self, GIT_CREDENTIAL_WRITES};
use super::gpg;
use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::Reach;
use crate::capability::words::Word;

const KEYGEN_READS: &str = "lyFLBEfvq";
const KEYGEN_READ_ACTIONS: &str = "lyFLB";
const KEYGEN_VALUES: &str = "abCDEFfGIJjMmNnOPrRSsTtVWwYZz";
const SECURITY_READS: [&str; 4] = [
    "show-keychain-info",
    "dump-keychain",
    "dump-trust-settings",
    "verify-cert",
];
const CERTUTIL_READS: [&str; 9] = [
    "dump",
    "verify",
    "hashfile",
    "store",
    "viewstore",
    "encode",
    "decode",
    "encodehex",
    "decodehex",
];
const CERTUTIL_MODIFIERS: [&str; 9] = [
    "f",
    "user",
    "enterprise",
    "grouppolicy",
    "split",
    "silent",
    "v",
    "gmt",
    "seconds",
];

const KEYGEN_GENERATES: &str = "abCfmNOqtZ";

fn plain_key_path(path: &str) -> bool {
    let normal = path.replace('\\', "/");
    !normal.is_empty()
        && !normal.starts_with('~')
        && !normal.contains(['$', '`', '%'])
        && !normal.split('/').any(|part| part == ".ssh" || part == "..")
}

fn generated_key(args: &[String]) -> Option<String> {
    let mut file = None;
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        index += 1;
        let cluster = arg.strip_prefix('-').filter(|rest| !rest.is_empty())?;
        for (at, letter) in cluster.char_indices() {
            if !KEYGEN_GENERATES.contains(letter) {
                return None;
            }
            if !KEYGEN_VALUES.contains(letter) {
                continue;
            }
            let rest = &cluster[at + letter.len_utf8()..];
            let value = if rest.is_empty() {
                index += 1;
                args.get(index - 1).cloned()
            } else {
                Some(rest.to_string())
            };
            if letter == 'f' {
                file = value;
            }
            break;
        }
    }
    file.filter(|path| plain_key_path(path))
}

pub(super) fn key_files(args: &[Word], analysis: &mut Analysis) {
    let texts: Vec<String> = args.iter().map(|word| word.text.clone()).collect();
    let Some(file) = generated_key(&texts) else {
        return;
    };
    analysis.writes_placed();
    for path in [file.clone(), format!("{file}.pub")] {
        analysis.write(&Word::literal(&path));
    }
}

fn ssh_keygen(args: &[String]) -> bool {
    if generated_key(args).is_some() {
        return false;
    }
    let mut reads = false;
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        index += 1;
        let Some(cluster) = arg.strip_prefix('-').filter(|rest| !rest.is_empty()) else {
            continue;
        };
        for (at, letter) in cluster.char_indices() {
            if !KEYGEN_READS.contains(letter) {
                return true;
            }
            reads |= KEYGEN_READ_ACTIONS.contains(letter);
            if KEYGEN_VALUES.contains(letter) {
                index += usize::from(at + letter.len_utf8() == cluster.len());
                break;
            }
        }
    }
    !reads
}

fn security(args: &[String]) -> bool {
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        match arg.as_str() {
            "-i" => return true,
            "-p" => index += 2,
            "-h" | "-l" | "-q" | "-v" => index += 1,
            text if text.starts_with('-') => return true,
            _ => break,
        }
    }
    let Some(sub) = args.get(index) else {
        return false;
    };
    let rest = &args[index + 1..];
    let sets = rest.iter().any(|arg| arg == "-s");
    let read = sub.starts_with("find-")
        || SECURITY_READS.contains(&sub.as_str())
        || (matches!(
            sub.as_str(),
            "list-keychains" | "default-keychain" | "login-keychain"
        ) && !sets)
        || (sub == "cms" && rest.iter().any(|arg| arg == "-D"));
    !read
}

fn keyring(args: &[String]) -> bool {
    let mut index = 0;
    let mut listing = false;
    while let Some(arg) = args.get(index) {
        match arg.as_str() {
            "-b" | "--keyring-backend" | "-p" | "--keyring-path" => index += 2,
            "--list-backends" | "-h" | "--help" => {
                listing = true;
                index += 1;
            }
            text if text.starts_with("--keyring-backend=")
                || text.starts_with("--keyring-path=") =>
            {
                index += 1;
            }
            text if text.starts_with('-') => return true,
            _ => break,
        }
    }
    match args.get(index) {
        Some(sub) => sub != "get",
        None => !listing && index > 0,
    }
}

fn python_keyring(args: &[String]) -> bool {
    args.windows(2)
        .position(|pair| pair[0] == "-m" && pair[1] == "keyring")
        .is_some_and(|position| keyring(&args[position + 2..]))
}

fn cmdkey(args: &[String]) -> bool {
    args.iter()
        .any(|arg| !arg.to_ascii_lowercase().starts_with("/list"))
}

fn certutil(args: &[String]) -> bool {
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        index += 1;
        let Some(verb) = arg.strip_prefix(['-', '/']) else {
            continue;
        };
        let verb = verb.to_ascii_lowercase();
        if verb == "p" {
            index += 1;
            continue;
        }
        if !CERTUTIL_MODIFIERS.contains(&verb.as_str()) && !CERTUTIL_READS.contains(&verb.as_str())
        {
            return true;
        }
    }
    false
}

pub(super) fn writes(name: &str, args: &[String]) -> bool {
    match name {
        "gpg" | "gpg2" => gpg::gpg(args),
        "ssh-keygen" => ssh_keygen(args),
        "security" => security(args),
        "keyring" => keyring(args),
        "cmdkey" => cmdkey(args),
        "certutil" => certutil(args),
        "git" => git_config::git(args),
        name if name.starts_with("python") || name == "py" => python_keyring(args),
        "import-pfxcertificate"
        | "import-certificate"
        | "new-storedcredential"
        | "remove-storedcredential" => true,
        name if name.starts_with("git-credential-") => args
            .iter()
            .any(|arg| GIT_CREDENTIAL_WRITES.contains(&arg.as_str())),
        _ => false,
    }
}

const CERTUTIL_CONVERSIONS: [&str; 4] = ["decode", "encode", "decodehex", "encodehex"];

pub(super) fn certutil_outputs(args: &[Word], analysis: &mut Analysis) {
    let Some(position) = args.iter().position(|word| {
        word.text
            .strip_prefix(['-', '/'])
            .is_some_and(|verb| CERTUTIL_CONVERSIONS.contains(&verb.to_ascii_lowercase().as_str()))
    }) else {
        return;
    };
    let operands: Vec<&Word> = args[position + 1..]
        .iter()
        .filter(|word| !word.text.starts_with(['-', '/']))
        .collect();
    if let Some(output) = operands.get(1) {
        analysis.writes_placed();
        analysis.locate_word(output, Reach::Write);
    }
}
