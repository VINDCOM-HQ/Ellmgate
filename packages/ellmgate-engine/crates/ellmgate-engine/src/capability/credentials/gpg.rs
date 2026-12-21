use super::options::resolve;
use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::Reach;
use crate::capability::words::Word;

const GPG_READS: [&str; 32] = [
    "list-keys",
    "list-public-keys",
    "list-secret-keys",
    "list-sigs",
    "list-signatures",
    "check-sigs",
    "check-signatures",
    "fingerprint",
    "verify",
    "verify-files",
    "decrypt",
    "decrypt-files",
    "encrypt",
    "encrypt-files",
    "symmetric",
    "sign",
    "clearsign",
    "clear-sign",
    "detach-sign",
    "export",
    "export-secret-keys",
    "export-secret-subkeys",
    "show-keys",
    "list-packets",
    "print-md",
    "version",
    "help",
    "list-config",
    "dump-options",
    "armor",
    "with-colons",
    "store",
];
const GPG_QUIET: [&str; 22] = [
    "batch",
    "yes",
    "no",
    "quiet",
    "verbose",
    "no-tty",
    "with-fingerprint",
    "with-keygrip",
    "with-subkey-fingerprint",
    "with-secret",
    "textmode",
    "dry-run",
    "always-trust",
    "no-greeting",
    "no-verbose",
    "no-armor",
    "utf8-strings",
    "fixed-list-mode",
    "throw-keyids",
    "use-agent",
    "no-autostart",
    "expert",
];
const GPG_VALUES: [&str; 24] = [
    "output",
    "recipient",
    "hidden-recipient",
    "default-key",
    "local-user",
    "homedir",
    "status-fd",
    "logger-fd",
    "passphrase-fd",
    "passphrase-file",
    "passphrase",
    "pinentry-mode",
    "trust-model",
    "compress-level",
    "cipher-algo",
    "digest-algo",
    "list-options",
    "verify-options",
    "export-options",
    "keyid-format",
    "default-recipient",
    "recipient-file",
    "status-file",
    "keyring",
];
const GPG_WRITES: [&str; 42] = [
    "import",
    "gen-key",
    "generate-key",
    "full-gen-key",
    "full-generate-key",
    "quick-gen-key",
    "quick-generate-key",
    "recv-keys",
    "receive-keys",
    "fetch-keys",
    "refresh-keys",
    "locate-keys",
    "locate-external-keys",
    "import-ownertrust",
    "edit-key",
    "key-edit",
    "card-edit",
    "edit-card",
    "sign-key",
    "lsign-key",
    "quick-sign-key",
    "quick-lsign-key",
    "passwd",
    "change-passphrase",
    "gen-revoke",
    "generate-revocation",
    "update-trustdb",
    "check-trustdb",
    "delete-keys",
    "delete-secret-keys",
    "delete-secret-and-public-keys",
    "quick-addkey",
    "quick-add-key",
    "quick-adduid",
    "quick-add-uid",
    "quick-revuid",
    "quick-revoke-uid",
    "quick-set-expire",
    "quick-set-primary-uid",
    "send-keys",
    "search-keys",
    "card-status",
];
const GPG_SHORT_QUIET: &str = "kKdesabcqvnt";
const GPG_SHORT_VALUES: &str = "oruzRf";

fn gpg_known() -> Vec<&'static str> {
    GPG_READS
        .iter()
        .chain(GPG_QUIET.iter())
        .chain(GPG_VALUES.iter())
        .chain(GPG_WRITES.iter())
        .copied()
        .collect()
}

fn gpg_short(cluster: &str) -> Option<bool> {
    for (at, letter) in cluster.char_indices() {
        if GPG_SHORT_VALUES.contains(letter) {
            return Some(at + letter.len_utf8() == cluster.len());
        }
        if !GPG_SHORT_QUIET.contains(letter) {
            return None;
        }
    }
    Some(false)
}

pub(super) fn gpg(args: &[String]) -> bool {
    let known = gpg_known();
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        index += 1;
        if arg == "--" {
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            let given = long.split_once('=').map_or(long, |(name, _)| name);
            let Some(name) = resolve(given, &known) else {
                return true;
            };
            if GPG_VALUES.contains(&name) {
                index += usize::from(!long.contains('='));
                continue;
            }
            if !GPG_READS.contains(&name) && !GPG_QUIET.contains(&name) {
                return true;
            }
            continue;
        }
        if let Some(cluster) = arg.strip_prefix('-').filter(|rest| !rest.is_empty()) {
            match gpg_short(cluster) {
                Some(takes_next) => index += usize::from(takes_next),
                None => return true,
            }
        }
    }
    false
}

const GPG_SIBLING_LONG: [&str; 9] = [
    "encrypt",
    "sign",
    "store",
    "encrypt-files",
    "clearsign",
    "clear-sign",
    "detach-sign",
    "symmetric",
    "sign-files",
];

fn gpg_operands(args: &[Word]) -> (bool, Vec<&Word>) {
    let known = gpg_known();
    let mut sibling = false;
    let mut operands = Vec::new();
    let mut index = 0;
    while let Some(word) = args.get(index) {
        index += 1;
        let text = word.text.as_str();
        if let Some(long) = text.strip_prefix("--") {
            let given = long.split_once('=').map_or(long, |(name, _)| name);
            let name = resolve(given, &known).unwrap_or(given);
            sibling |= GPG_SIBLING_LONG.contains(&name);
            if GPG_VALUES.contains(&name) && !long.contains('=') {
                index += 1;
            }
            continue;
        }
        if let Some(cluster) = text.strip_prefix('-').filter(|rest| !rest.is_empty()) {
            sibling |= cluster.contains(['e', 's', 'b', 'c']);
            index += usize::from(gpg_short(cluster).unwrap_or(false));
            continue;
        }
        operands.push(word);
    }
    (sibling, operands)
}

pub(super) fn gpg_output(args: &[Word], analysis: &mut Analysis) {
    let output_named = args.iter().any(|word| {
        matches!(word.text.as_str(), "-o" | "--output") || word.text.starts_with("--output=")
    });
    let (sibling, operands) = gpg_operands(args);
    if sibling && !output_named {
        for operand in operands.into_iter().filter(|word| word.text != "-") {
            crate::capability::code::written(analysis, &format!("{}.gpg", operand.text));
        }
    }
    for (index, word) in args.iter().enumerate() {
        let value = match word.text.as_str() {
            "-o" | "--output" => args.get(index + 1).cloned(),
            text => text.strip_prefix("--output=").map(|rest| Word {
                text: rest.to_string(),
                ..word.clone()
            }),
        };
        if let Some(target) = value.filter(|target| target.text != "-") {
            analysis.locate_word(&target, Reach::Write);
        }
    }
}
