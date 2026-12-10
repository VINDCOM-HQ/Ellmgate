use super::*;

const USER_SID: &str = "S-1-5-21-1-2-3-1001";
const MEDIUM: u32 = 0x2000;
const SYSTEM_RID: u32 = 0x4000;
const CHANGE_NOTIFY: u32 = 23;
const SHUTDOWN: u32 = 19;

fn group(sid: &str, enabled: bool) -> TokenGroup {
    TokenGroup {
        sid: sid.to_string(),
        enabled,
    }
}

fn standard_user() -> WindowsFacts {
    WindowsFacts {
        user_sid: USER_SID.to_string(),
        groups: vec![group("S-1-1-0", true), group("S-1-5-32-545", true)],
        elevation_type: ElevationType::Default,
        token_elevated: false,
        integrity_rid: Some(MEDIUM),
        privileges: vec![CHANGE_NOTIFY, SHUTDOWN],
        silent_elevation: None,
    }
}

fn windows(facts: WindowsFacts) -> Privilege {
    classify(&Facts::Windows(facts))
}

fn kinds(privilege: &Privilege) -> Vec<&'static str> {
    privilege.kinds.iter().map(|kind| kind.as_str()).collect()
}

#[test]
fn a_standard_windows_user_is_not_elevated() {
    let privilege = windows(standard_user());
    assert!(!privilege.elevated);
    assert!(privilege.kinds.is_empty());
}

#[test]
fn every_windows_service_account_is_elevated() {
    for sid in [SYSTEM_SID, LOCAL_SERVICE_SID, NETWORK_SERVICE_SID] {
        let privilege = windows(WindowsFacts {
            user_sid: sid.to_string(),
            ..standard_user()
        });
        assert!(privilege.elevated, "{sid}");
        assert!(privilege.kinds.contains(&PrivilegeKind::SystemAccount));
    }
}

#[test]
fn the_service_group_is_elevated() {
    let mut facts = standard_user();
    facts.groups.push(group(SERVICE_GROUP_SID, true));
    assert_eq!(kinds(&windows(facts)), ["service_account"]);
}

#[test]
fn administrators_enabled_in_the_token_is_elevated_even_with_uac_off() {
    let mut facts = standard_user();
    facts.groups.push(group(ADMINISTRATORS_SID, true));
    let privilege = windows(facts);
    assert!(privilege.elevated);
    assert!(privilege.kinds.contains(&PrivilegeKind::Administrators));
}

#[test]
fn a_full_or_elevated_token_is_elevated() {
    let full = windows(WindowsFacts {
        elevation_type: ElevationType::Full,
        ..standard_user()
    });
    assert!(full.elevated);
    let flagged = windows(WindowsFacts {
        token_elevated: true,
        ..standard_user()
    });
    assert_eq!(kinds(&flagged), ["full_token"]);
}

#[test]
fn high_or_system_integrity_is_elevated_and_an_unknown_level_fails_safe() {
    for rid in [Some(HIGH_INTEGRITY_RID), Some(SYSTEM_RID), None] {
        let privilege = windows(WindowsFacts {
            integrity_rid: rid,
            ..standard_user()
        });
        assert!(privilege.elevated, "{rid:?}");
        assert!(privilege.kinds.contains(&PrivilegeKind::HighIntegrity));
    }
}

#[test]
fn an_enabled_privileged_group_is_elevated() {
    for sid in PRIVILEGED_GROUP_SIDS {
        let mut facts = standard_user();
        facts.groups.push(group(sid, true));
        assert_eq!(kinds(&windows(facts)), ["privileged_group"], "{sid}");
        let mut disabled = standard_user();
        disabled.groups.push(group(sid, false));
        assert!(!windows(disabled).elevated, "{sid}");
    }
}

#[test]
fn every_privileged_right_is_elevated_even_when_disabled() {
    for luid in PRIVILEGED_RIGHTS {
        let mut facts = standard_user();
        facts.privileges.push(luid);
        assert_eq!(kinds(&windows(facts)), ["privileged_right"], "{luid}");
    }
}

#[test]
fn a_filtered_administrator_at_medium_is_elevatable_not_elevated() {
    let mut facts = standard_user();
    facts.groups.push(group(ADMINISTRATORS_SID, false));
    facts.elevation_type = ElevationType::Limited;
    let privilege = windows(facts.clone());
    assert!(!privilege.elevated);
    assert_eq!(kinds(&privilege), ["elevatable"]);
    facts.silent_elevation = Some(true);
    let silent = windows(facts);
    assert!(!silent.elevated);
    assert_eq!(kinds(&silent), ["elevatable", "silent_elevation"]);
}

#[test]
fn an_unknown_elevation_type_fails_safe() {
    let privilege = windows(WindowsFacts {
        elevation_type: ElevationType::Unknown,
        ..standard_user()
    });
    assert!(privilege.elevated);
    assert_eq!(kinds(&privilege), ["undetermined"]);
}

fn unix_user() -> UnixFacts {
    UnixFacts {
        uids: vec![1000, 1000, 1000, 1000],
        capabilities: vec![0, 0, 0],
        user_namespace: false,
        group_names: vec![String::from("staff")],
    }
}

fn unix(facts: UnixFacts) -> Privilege {
    classify(&Facts::Unix(facts))
}

#[test]
fn a_normal_unix_user_is_not_elevated() {
    assert!(!unix(unix_user()).elevated);
}

#[test]
fn any_root_uid_is_elevated() {
    for index in 0..4 {
        let mut facts = unix_user();
        facts.uids[index] = 0;
        let privilege = unix(facts);
        assert!(privilege.elevated, "{index}");
        assert_eq!(kinds(&privilege), ["root"]);
    }
}

#[test]
fn any_capability_bit_is_elevated() {
    for index in 0..3 {
        let mut facts = unix_user();
        facts.capabilities[index] = 1 << 21;
        assert_eq!(kinds(&unix(facts)), ["capabilities"], "{index}");
    }
}

#[test]
fn root_in_a_user_namespace_is_elevated_and_reported_as_such() {
    let facts = UnixFacts {
        uids: vec![0, 0, 0, 0],
        user_namespace: true,
        ..unix_user()
    };
    let privilege = unix(facts);
    assert!(privilege.elevated);
    assert_eq!(kinds(&privilege), ["userns_root"]);
}

#[test]
fn root_equivalent_groups_are_reported_but_not_elevated() {
    for name in ROOT_EQUIVALENT_GROUPS {
        let mut facts = unix_user();
        facts.group_names.push(name.to_string());
        let privilege = unix(facts);
        assert!(!privilege.elevated, "{name}");
        assert_eq!(kinds(&privilege), ["root_equivalent_group"]);
    }
}

#[test]
fn a_macos_root_or_setuid_process_is_elevated_and_an_admin_user_is_not() {
    let admin = UnixFacts {
        uids: vec![501, 501],
        capabilities: Vec::new(),
        user_namespace: false,
        group_names: vec![String::from("admin")],
    };
    assert!(!unix(admin.clone()).elevated);
    let setuid = UnixFacts {
        uids: vec![501, 0],
        ..admin
    };
    assert!(unix(setuid).elevated);
}

#[test]
fn missing_uids_fail_safe() {
    let facts = UnixFacts {
        uids: Vec::new(),
        ..unix_user()
    };
    assert!(unix(facts).elevated);
}

#[test]
fn a_failure_or_an_unsupported_os_counts_as_elevated() {
    let failed = classify(&Facts::Failed);
    assert!(failed.elevated);
    assert_eq!(kinds(&failed), ["undetermined"]);
    let unsupported = classify(&Facts::Unsupported);
    assert!(unsupported.elevated);
    assert_eq!(kinds(&unsupported), ["unsupported_os"]);
    assert_eq!(Privilege::undetermined(), failed);
}

const STATUS: &str = "Name:\tellmgate\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\nGroups:\t4 24 999 1000\nCapInh:\t0000000000000000\nCapPrm:\t0000000000000000\nCapEff:\t0000000000000000\nCapBnd:\t000001ffffffffff\nCapAmb:\t0000000000000000\n";

#[test]
fn the_linux_status_file_is_read_into_uids_capabilities_and_groups() {
    let (uids, capabilities, groups) = parse_proc_status(STATUS).expect("parses");
    assert_eq!(uids, [1000, 1000, 1000, 1000]);
    assert_eq!(capabilities, [0, 0, 0]);
    assert_eq!(groups, [4, 24, 999, 1000]);
    let raised = STATUS.replace("CapEff:\t0000000000000000", "CapEff:\t0000000000200000");
    assert_eq!(
        parse_proc_status(&raised).expect("parses").1,
        [0x20_0000, 0, 0]
    );
}

#[test]
fn a_malformed_status_file_is_not_read() {
    assert!(parse_proc_status("Uid:\t1000\t1000\n").is_none());
    assert!(parse_proc_status(&STATUS.replace("CapAmb", "CapXyz")).is_none());
    assert!(parse_proc_status(&STATUS.replace("Uid:\t1000", "Uid:\tx")).is_none());
}

#[test]
fn only_the_identity_uid_map_is_the_initial_namespace() {
    assert!(initial_user_namespace("         0          0 4294967295\n"));
    assert!(!initial_user_namespace(
        "         0       1000          1\n"
    ));
    assert!(!initial_user_namespace(""));
}

#[test]
fn group_names_come_from_the_group_file() {
    let file = "root:x:0:\ndisk:x:6:\ndocker:x:999:alice\nstaff:x:1000:\n";
    assert_eq!(group_names(file, &[6, 999]), ["disk", "docker"]);
    assert!(group_names(file, &[42]).is_empty());
}

#[test]
fn only_signals_do_not_elevate() {
    let signals = [
        PrivilegeKind::Elevatable,
        PrivilegeKind::SilentElevation,
        PrivilegeKind::RootEquivalentGroup,
    ];
    for kind in signals {
        assert!(!kind.elevates(), "{}", kind.as_str());
    }
    assert!(PrivilegeKind::Undetermined.elevates());
}

#[cfg(target_os = "windows")]
#[test]
fn this_windows_process_can_be_inspected() {
    let privilege = inspect();
    assert!(
        !privilege.kinds.contains(&PrivilegeKind::Undetermined),
        "{privilege:?}"
    );
}

#[test]
fn the_detection_module_has_no_unsafe_code() {
    let source = include_str!("privilege.rs");
    assert!(!source.contains("unsafe"));
}
