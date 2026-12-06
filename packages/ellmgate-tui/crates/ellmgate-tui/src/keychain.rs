use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, anyhow, bail};

const STORAGE_SERVICE: &str = "com.ellmgate.local-storage";
const SECURITY_TOOL: &str = "/usr/bin/security";
const KEY_LOCK: &str = ".key.lock";
const MAX_SCAN_DEPTH: usize = 4;

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct Item {
    pub service: String,
    pub account: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StoreRoot {
    pub path: PathBuf,
    pub account: Option<String>,
    pub records: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Protection {
    Protects { path: PathBuf, records: usize },
    Orphaned,
}

pub(crate) fn parse_dump(dump: &str) -> Vec<Item> {
    let mut items = Vec::new();
    let mut service = None;
    let mut account = None;
    for line in dump.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("keychain:") {
            push_item(&mut items, service.take(), account.take());
            continue;
        }
        if let Some(value) = attribute_value(trimmed, "svce") {
            service = Some(value);
        } else if let Some(value) = attribute_value(trimmed, "acct") {
            account = Some(value);
        }
    }
    push_item(&mut items, service, account);
    items.sort();
    items.dedup();
    items
}

fn push_item(items: &mut Vec<Item>, service: Option<String>, account: Option<String>) {
    if let (Some(service), Some(account)) = (service, account)
        && service.to_ascii_lowercase().contains("ellmgate")
    {
        items.push(Item { service, account });
    }
}

fn attribute_value(line: &str, name: &str) -> Option<String> {
    let prefix = format!("\"{name}\"<blob>=\"");
    let rest = line.strip_prefix(&prefix)?;
    rest.strip_suffix('"').map(str::to_string)
}

pub(crate) fn is_storage_account(account: &str) -> bool {
    account.len() == 64 && account.chars().all(|value| value.is_ascii_hexdigit())
}

pub(crate) fn classify(account: &str, roots: &[StoreRoot]) -> Protection {
    roots
        .iter()
        .find(|root| root.account.as_deref() == Some(account))
        .map_or(Protection::Orphaned, |root| Protection::Protects {
            path: root.path.clone(),
            records: root.records,
        })
}

pub(crate) fn scan_store_roots(app_root: &Path) -> Vec<StoreRoot> {
    let mut roots = Vec::new();
    let mut pending = vec![(app_root.to_path_buf(), 0usize)];
    while let Some((directory, depth)) = pending.pop() {
        if directory.join(KEY_LOCK).is_file() {
            roots.push(StoreRoot {
                account: ellmgate_local_storage::stored_account_id(&directory)
                    .ok()
                    .flatten(),
                records: count_records(&directory),
                path: directory,
            });
            continue;
        }
        if depth >= MAX_SCAN_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry
                .file_type()
                .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
            {
                pending.push((entry.path(), depth + 1));
            }
        }
    }
    roots.sort_by(|left, right| left.path.cmp(&right.path));
    roots
}

fn every_store_recorded_its_key(roots: &[StoreRoot]) -> bool {
    roots.iter().all(|root| root.account.is_some())
}

fn count_records(root: &Path) -> usize {
    let mut pending = vec![root.to_path_buf()];
    let mut records = 0;
    while let Some(directory) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|value| value == "json") {
                records += 1;
            }
        }
    }
    records
}

pub(crate) fn render(items: &[Item], roots: &[StoreRoot]) -> String {
    let mut output = String::from("Ellmgate keychain items\n");
    let (storage, other): (Vec<_>, Vec<_>) = items
        .iter()
        .partition(|item| item.service == STORAGE_SERVICE);

    output.push_str(&format!("\nEncryption keys ({STORAGE_SERVICE})\n"));
    if storage.is_empty() {
        output.push_str("  none found\n");
    }
    for item in &storage {
        match classify(&item.account, roots) {
            Protection::Protects { path, records } => output.push_str(&format!(
                "  protects   {}  {}  {records} record(s)\n",
                item.account,
                path.display()
            )),
            Protection::Orphaned if every_store_recorded_its_key(roots) => {
                output.push_str(&format!(
                    "  orphaned   {}  no protected data found on this machine\n",
                    item.account
                ))
            }
            Protection::Orphaned => output.push_str(&format!(
                "  unmatched  {}  cannot tell yet; a store below has not recorded its key\n",
                item.account
            )),
        }
    }

    let unmatched: Vec<_> = roots.iter().filter(|root| root.account.is_none()).collect();
    if !unmatched.is_empty() {
        output.push_str("\nProtected data whose key is not yet recorded\n");
        for root in unmatched {
            output.push_str(&format!(
                "  unknown    {}  {} record(s)\n",
                root.path.display(),
                root.records
            ));
        }
        output.push_str("  Open Ellmgate once to record which key protects these.\n");
    }

    if !other.is_empty() {
        output.push_str("\nOther Ellmgate components (not managed by the TUI)\n");
        let mut by_service: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for item in &other {
            by_service
                .entry(item.service.as_str())
                .or_default()
                .push(item.account.as_str());
        }
        for (service, accounts) in by_service {
            for account in accounts {
                output.push_str(&format!("  {service}  {account}\n"));
            }
        }
        output.push_str(
            "  Remove one with: security delete-generic-password -s <service> -a <account>\n",
        );
    }

    output.push_str(
        "\nEvery encryption key is random and cannot be regenerated. Removing a key that\n\
         still protects data makes that data permanently unreadable.\n\
         Remove one with: ellmgate-tui keychain forget <account> --yes\n",
    );
    output
}

pub(crate) fn dump_keychain() -> Result<String> {
    let output = Command::new(SECURITY_TOOL)
        .arg("dump-keychain")
        .output()
        .context("could not read the operating-system credential store")?;
    String::from_utf8(output.stdout)
        .map_err(|_| anyhow!("the operating-system credential store returned unreadable output"))
}

fn app_data_root() -> Result<PathBuf> {
    let secure = ellmgate_tui_core::user_storage::data_root()
        .ok_or_else(|| anyhow!("per-user data directory is unavailable"))?;
    Ok(secure
        .parent()
        .map_or(secure.clone(), |parent| parent.to_path_buf()))
}

pub(crate) fn list() -> Result<String> {
    let roots = scan_store_roots(&app_data_root()?);
    let items = parse_dump(&dump_keychain()?);
    Ok(render(&items, &roots))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Removal {
    Blocked(String),
    Confirm(String),
    Proceed(String),
}

pub(crate) fn plan_removal(account: &str, roots: &[StoreRoot], confirmed: bool) -> Removal {
    if !is_storage_account(account) {
        return Removal::Blocked(format!(
            "'{account}' is not an Ellmgate encryption key account. Run 'ellmgate-tui keychain' to list them."
        ));
    }
    let warning = removal_warning(account, roots);
    if confirmed {
        Removal::Proceed(warning)
    } else {
        Removal::Confirm(format!("{warning}\nRe-run with --yes to remove it.\n"))
    }
}

pub(crate) fn forget(account: &str, confirmed: bool) -> Result<String> {
    if let Removal::Blocked(message) = plan_removal(account, &[], confirmed) {
        bail!(message)
    }
    let roots = scan_store_roots(&app_data_root()?);
    match plan_removal(account, &roots, confirmed) {
        Removal::Blocked(message) => bail!(message),
        Removal::Confirm(message) => Ok(message),
        Removal::Proceed(warning) => {
            ellmgate_local_storage::forget_account(account)?;
            Ok(format!(
                "{warning}\nRemoved the encryption key {account}.\n"
            ))
        }
    }
}

pub(crate) fn removal_warning(account: &str, roots: &[StoreRoot]) -> String {
    let unrecorded = roots.iter().filter(|root| root.account.is_none()).count();
    let mut warning = match classify(account, roots) {
        Protection::Protects { path, records } => format!(
            "This key protects {records} record(s) in {}.\nRemoving it makes that data permanently unreadable. The key is random and cannot be regenerated.",
            path.display()
        ),
        Protection::Orphaned if every_store_recorded_its_key(roots) => format!(
            "No protected data on this machine is recorded against {account}.\nThe key is random and cannot be regenerated, so removal is final."
        ),
        Protection::Orphaned => format!(
            "Cannot tell what {account} protects: a protected store below has not recorded its key.\nThe key is random and cannot be regenerated, so removal is final."
        ),
    };
    if unrecorded > 0 {
        warning.push_str(&format!(
            "\n{unrecorded} protected store(s) have not recorded their key yet, so this key may still protect one of them."
        ));
    }
    warning
}

#[cfg(test)]
mod tests {
    use super::*;

    const DUMP: &str = r#"keychain: "/Users/tester/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="aaaa"
    "svce"<blob>="Claude Code-credentials"
keychain: "/Users/tester/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="1111111111111111111111111111111111111111111111111111111111111111"
    "svce"<blob>="com.ellmgate.local-storage"
keychain: "/Users/tester/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="provider:tenant-x:openai"
    "svce"<blob>="ellmgate-cred"
"#;

    fn root(path: &str, account: Option<&str>, records: usize) -> StoreRoot {
        StoreRoot {
            path: PathBuf::from(path),
            account: account.map(str::to_string),
            records,
        }
    }

    #[test]
    fn only_ellmgate_items_are_reported_from_the_keychain_dump() {
        let items = parse_dump(DUMP);
        assert_eq!(
            items,
            vec![
                Item {
                    service: "com.ellmgate.local-storage".to_string(),
                    account: "1111111111111111111111111111111111111111111111111111111111111111"
                        .to_string(),
                },
                Item {
                    service: "ellmgate-cred".to_string(),
                    account: "provider:tenant-x:openai".to_string(),
                },
            ]
        );
    }

    #[test]
    fn a_key_is_matched_to_the_store_that_recorded_it() {
        let roots = vec![root("/data/credentials/one", Some("1111"), 4)];
        assert_eq!(
            classify("1111", &roots),
            Protection::Protects {
                path: PathBuf::from("/data/credentials/one"),
                records: 4,
            }
        );
        assert_eq!(classify("2222", &roots), Protection::Orphaned);
    }

    #[test]
    fn removing_a_key_that_protects_data_states_exactly_what_is_lost() {
        let roots = vec![root("/data/credentials/one", Some("1111"), 7)];
        let warning = removal_warning("1111", &roots);
        assert!(warning.contains("7 record(s)"));
        assert!(warning.contains("/data/credentials/one"));
        assert!(warning.contains("permanently unreadable"));
        assert!(warning.contains("cannot be regenerated"));
    }

    #[test]
    fn an_unrecorded_store_keeps_every_removal_uncertain() {
        let roots = vec![root("/data/history/two", None, 3)];
        let warning = removal_warning("1111", &roots);
        assert!(warning.contains("Cannot tell"));
        assert!(warning.contains("may still protect"));
    }

    #[test]
    fn nothing_is_ever_removed_without_explicit_confirmation() {
        let roots = vec![root("/data/credentials/one", Some("1111"), 7)];
        for account in [
            "1111111111111111111111111111111111111111111111111111111111111111",
            "2222222222222222222222222222222222222222222222222222222222222222",
        ] {
            match plan_removal(account, &roots, false) {
                Removal::Confirm(message) => {
                    assert!(message.contains("cannot be regenerated"));
                    assert!(message.contains("--yes"));
                }
                other => panic!("unconfirmed removal must not proceed: {other:?}"),
            }
        }
        assert!(matches!(
            plan_removal(
                "1111111111111111111111111111111111111111111111111111111111111111",
                &roots,
                true
            ),
            Removal::Proceed(_)
        ));
        assert!(matches!(
            plan_removal("provider:tenant-x:openai", &roots, true),
            Removal::Blocked(_)
        ));
    }

    #[test]
    fn a_non_storage_account_is_never_removable_by_this_command() {
        assert!(!is_storage_account("provider:tenant-x:openai"));
        assert!(!is_storage_account("Ellmgate/CredentialKey"));
        assert!(is_storage_account(
            "1111111111111111111111111111111111111111111111111111111111111111"
        ));
        let error = forget("provider:tenant-x:openai", true).unwrap_err();
        assert!(error.to_string().contains("not an Ellmgate encryption key"));
    }

    #[test]
    fn listing_names_the_data_a_key_protects_and_defaults_to_no_removal() {
        let items = parse_dump(DUMP);
        let roots = vec![
            root(
                "/data/credentials/one",
                Some("1111111111111111111111111111111111111111111111111111111111111111"),
                9,
            ),
            root("/data/history/two", None, 3),
        ];
        let rendered = render(&items, &roots);
        assert!(rendered.contains("protects   1111"));
        assert!(rendered.contains("9 record(s)"));
        assert!(rendered.contains("unknown    /data/history/two"));
        assert!(rendered.contains("ellmgate-cred  provider:tenant-x:openai"));
        assert!(rendered.contains("security delete-generic-password"));
        assert!(rendered.contains("forget <account> --yes"));
    }

    #[test]
    fn store_roots_are_discovered_by_their_key_lock_at_any_depth() {
        let app_root =
            std::env::temp_dir().join(format!("ellmgate-keychain-depth-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&app_root);
        let shallow = app_root.join("identity-cache");
        let deep = app_root.join("storage").join("identities").join("ns-a");
        for store in [&shallow, &deep] {
            std::fs::create_dir_all(store).unwrap();
            std::fs::write(store.join(".key.lock"), b"").unwrap();
            std::fs::write(store.join("record.json"), b"x").unwrap();
        }
        std::fs::create_dir_all(app_root.join("logs")).unwrap();

        let roots = scan_store_roots(&app_root);

        let found: Vec<_> = roots.iter().map(|root| root.path.clone()).collect();
        assert!(found.contains(&shallow), "{found:?}");
        assert!(found.contains(&deep), "{found:?}");
        assert_eq!(roots.len(), 2);
        assert!(roots.iter().all(|root| root.records == 1));
        let _ = std::fs::remove_dir_all(&app_root);
    }

    #[test]
    fn a_key_is_never_called_orphaned_while_any_store_has_not_recorded_its_key() {
        let incomplete = vec![root("/data/identity-cache", None, 2)];
        let rendered = render(
            &[Item {
                service: STORAGE_SERVICE.to_string(),
                account: "1111".to_string(),
            }],
            &incomplete,
        );
        assert!(!rendered.contains("orphaned"), "{rendered}");
        assert!(rendered.contains("unmatched"), "{rendered}");
        assert!(!removal_warning("1111", &incomplete).contains("No protected data"));

        let complete = vec![root("/data/identity-cache", Some("2222"), 2)];
        assert!(
            render(
                &[Item {
                    service: STORAGE_SERVICE.to_string(),
                    account: "1111".to_string(),
                }],
                &complete,
            )
            .contains("orphaned")
        );
    }

    #[test]
    fn records_are_counted_recursively_and_a_plain_directory_is_not_a_store() {
        let app_root =
            std::env::temp_dir().join(format!("ellmgate-keychain-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&app_root);
        let store = app_root.join("secure").join("credentials").join("ns-a");
        std::fs::create_dir_all(store.join("tui")).unwrap();
        std::fs::write(store.join(KEY_LOCK), b"").unwrap();
        std::fs::write(store.join("tui/history.json"), b"x").unwrap();
        std::fs::write(store.join("tokens.json"), b"x").unwrap();
        let plain = app_root.join("secure").join("credentials").join("ns-b");
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::write(plain.join("stray.json"), b"x").unwrap();

        let roots = scan_store_roots(&app_root);

        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].path, store);
        assert_eq!(roots[0].records, 2);
        assert_eq!(roots[0].account, None);
        let _ = std::fs::remove_dir_all(&app_root);
    }
}
