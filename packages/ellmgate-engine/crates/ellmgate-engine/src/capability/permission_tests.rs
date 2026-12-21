use super::{Capability, Dialect, canonical_permission, is_capability_permission};

#[test]
fn every_capability_round_trips_through_its_permission_name() {
    for capability in Capability::ALL {
        assert_eq!(Capability::from_name(capability.name()), Some(capability));
        assert_eq!(
            Capability::from_permission(&capability.permission()),
            Some(capability)
        );
        assert_eq!(
            Capability::from_permission(&format!("bash:{}", capability.name())),
            Some(capability)
        );
    }
    assert_eq!(
        Capability::FileDelete.permission(),
        "capability:file_delete"
    );
    assert_eq!(Capability::from_permission("read"), None);
    assert_eq!(Capability::from_permission("capability:unknown"), None);
}

#[test]
fn legacy_bash_category_permissions_are_read_as_capabilities() {
    assert_eq!(
        canonical_permission("bash:file_delete"),
        "capability:file_delete"
    );
    assert_eq!(canonical_permission("bash:*"), "capability:*");
    assert_eq!(canonical_permission("bash"), "bash");
    assert_eq!(canonical_permission("edit"), "edit");
    assert!(is_capability_permission("bash:network_outbound"));
    assert!(is_capability_permission("capability:*"));
    assert!(!is_capability_permission("bash"));
    assert!(!is_capability_permission("*"));
}

#[test]
fn only_file_changes_stay_quiet_when_no_rule_names_them() {
    for capability in Capability::ALL {
        assert_eq!(
            capability.asks_by_default(),
            !matches!(
                capability,
                Capability::FileWrite | Capability::PersistenceWrite | Capability::RootDelete
            ),
            "{capability:?}"
        );
    }
}

#[test]
fn shells_map_to_their_dialect() {
    for (binary, dialect) in [
        ("/bin/bash", Dialect::Posix),
        ("/bin/zsh", Dialect::Posix),
        ("/bin/sh", Dialect::Posix),
        ("/usr/bin/fish", Dialect::Posix),
        ("/bin/dash", Dialect::Posix),
        ("C:\\Program Files\\Git\\bin\\bash.exe", Dialect::Posix),
        ("wsl.exe", Dialect::Posix),
        ("powershell.exe", Dialect::PowerShell),
        (
            "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
            Dialect::PowerShell,
        ),
        ("pwsh", Dialect::PowerShell),
        ("/usr/local/bin/pwsh", Dialect::PowerShell),
        ("cmd.exe", Dialect::Cmd),
        ("C:\\Windows\\System32\\CMD.EXE", Dialect::Cmd),
    ] {
        assert_eq!(Dialect::of_shell(binary), dialect, "{binary}");
    }
}
