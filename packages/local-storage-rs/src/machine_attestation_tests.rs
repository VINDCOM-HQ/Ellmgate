use super::*;

fn ace(sid: &str, mask: u32) -> MakAce {
    MakAce {
        allow: true,
        inherit_only: false,
        mask,
        sid: sid.to_string(),
    }
}

const FILE_ALL_ACCESS: u32 = 0x001F_01FF;
const FILE_GENERIC_READ: u32 = 0x0012_0089;
const FILE_GENERIC_EXECUTE: u32 = 0x0012_00A0;
const ACCESS_SYSTEM_SECURITY: u32 = 0x0100_0000;
const READ_CONTROL: u32 = 0x0002_0000;

fn expected() -> Vec<MakAce> {
    vec![
        ace("S-1-5-18", GENERIC_ALL),
        ace("S-1-5-32-544", GENERIC_ALL),
        ace("S-1-5-4", GENERIC_READ | GENERIC_EXECUTE),
        ace("S-1-3-4", READ_CONTROL),
    ]
}

#[test]
fn the_sddl_assigns_administrators_as_owner_and_neutralises_implicit_owner_rights() {
    assert_eq!(
        MAK_SECURITY_SDDL,
        "O:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;IU)(A;;RC;;;OW)"
    );
}

#[test]
fn only_system_or_administrators_may_own_the_key() {
    assert!(owner_is_expected("S-1-5-18"));
    assert!(owner_is_expected("S-1-5-32-544"));
    for owner in ["", "S-1-5-4", "S-1-5-11", "S-1-1-0", "S-1-5-21-1-2-3-1001"] {
        assert!(!owner_is_expected(owner), "{owner}");
    }
}

#[test]
fn system_and_administrators_need_exactly_full_control() {
    for partial in [
        GENERIC_READ,
        GENERIC_READ | GENERIC_EXECUTE,
        FILE_ALL_ACCESS & !DELETE,
        GENERIC_ALL | ACCESS_SYSTEM_SECURITY,
        FILE_ALL_ACCESS | ACCESS_SYSTEM_SECURITY,
    ] {
        for slot in [0, 1] {
            let mut aces = expected();
            aces[slot].mask = partial;
            assert!(!dacl_is_expected(true, &aces), "{slot} {partial:#x}");
        }
    }
}

#[test]
fn the_owner_rights_entry_grants_read_control_only() {
    let missing = expected()[..3].to_vec();
    assert!(!dacl_is_expected(true, &missing));
    for mask in [GENERIC_ALL, WRITE_DAC, READ_CONTROL | WRITE_DAC, 0] {
        let mut aces = expected();
        aces[3].mask = mask;
        assert!(!dacl_is_expected(true, &aces), "{mask:#x}");
    }
}

#[test]
fn key_names_follow_the_deployment_and_random_suffix_pattern() {
    assert!(valid_key_name("Ellmgate-MAK-0123456789abcdef-89abcdef"));
    for invalid in [
        "",
        "Ellmgate-MAK-0123456789abcdef",
        "Ellmgate-MAK-0123456789ABCDEF-89abcdef",
        "Ellmgate-MAK-0123456789abcdef-89abcde",
        "Ellmgate-MAK-0123456789abcdef-89abcdef0",
        "ellmgate-mak-0123456789abcdef-89abcdef",
        "Other-MAK-0123456789abcdef-89abcdef",
        "Ellmgate-MAK-0123456789abcdef-89abcdef\\..",
        "Ellmgate-MAK-0123456789abcdef-89abcdeg",
    ] {
        assert!(!valid_key_name(invalid), "{invalid}");
    }
}

#[test]
fn every_operation_refuses_a_name_outside_the_pattern_before_touching_the_os() {
    assert_eq!(
        create_machine_key("Other", false).err(),
        Some(MakError::InvalidName)
    );
    assert_eq!(
        machine_key_public("Other", MakStore::Software).err(),
        Some(MakError::InvalidName)
    );
    assert_eq!(
        sign_with_machine_key("Other", MakStore::Software, &|_| true, b"m").err(),
        Some(MakError::InvalidName)
    );
    assert_eq!(
        delete_machine_key("Other", MakStore::Platform).err(),
        Some(MakError::InvalidName)
    );
}

#[test]
fn the_expected_dacl_is_accepted_with_generic_or_mapped_rights() {
    assert!(dacl_is_expected(true, &expected()));
    let mapped = vec![
        ace("S-1-3-4", READ_CONTROL),
        ace("S-1-5-4", FILE_GENERIC_READ | FILE_GENERIC_EXECUTE),
        ace("S-1-5-32-544", FILE_ALL_ACCESS),
        ace("S-1-5-18", FILE_ALL_ACCESS),
    ];
    assert!(dacl_is_expected(true, &mapped));
}

#[test]
fn the_software_ksp_readback_with_residual_generic_bits_is_accepted() {
    let ksp_full_control = GENERIC_READ | GENERIC_WRITE | GENERIC_ALL | FILE_ALL_ACCESS;
    let readback = vec![
        ace("S-1-5-18", ksp_full_control),
        ace("S-1-5-32-544", ksp_full_control),
        ace(
            "S-1-5-4",
            GENERIC_READ | FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
        ),
        ace("S-1-3-4", READ_CONTROL),
    ];
    assert!(dacl_is_expected(true, &readback));
    for full in [
        GENERIC_ALL | FILE_ALL_ACCESS,
        GENERIC_ALL | GENERIC_EXECUTE,
        FILE_ALL_ACCESS | GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE,
    ] {
        let mut aces = expected();
        aces[0].mask = full;
        assert!(dacl_is_expected(true, &aces), "{full:#x}");
    }
}

#[test]
fn residual_generic_bits_never_stand_in_for_full_control() {
    for partial in [
        GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE,
        GENERIC_WRITE,
        (FILE_ALL_ACCESS & !DELETE) | GENERIC_READ | GENERIC_WRITE,
        GENERIC_ALL | FILE_ALL_ACCESS | ACCESS_SYSTEM_SECURITY,
        GENERIC_ALL | FILE_ALL_ACCESS | MAXIMUM_ALLOWED,
        GENERIC_ALL | GENERIC_READ | FILE_READ_DATA,
    ] {
        for slot in [0, 1] {
            let mut aces = expected();
            aces[slot].mask = partial;
            assert!(!dacl_is_expected(true, &aces), "{slot} {partial:#x}");
        }
    }
}

#[test]
fn any_deviation_from_the_expected_dacl_is_refused() {
    assert!(!dacl_is_expected(false, &expected()));
    let mut extra = expected();
    extra.push(ace("S-1-1-0", GENERIC_READ));
    assert!(!dacl_is_expected(true, &extra));
    let missing = [expected()[..2].to_vec(), expected()[3..].to_vec()].concat();
    assert!(!dacl_is_expected(true, &missing));
    let mut duplicate = expected();
    duplicate[1] = ace("S-1-5-18", GENERIC_ALL);
    assert!(!dacl_is_expected(true, &duplicate));
    for forbidden in [
        GENERIC_ALL,
        GENERIC_WRITE,
        DELETE,
        WRITE_DAC,
        WRITE_OWNER,
        MAXIMUM_ALLOWED,
        FILE_WRITE_DATA,
        FILE_APPEND_DATA,
        FILE_WRITE_EA,
        FILE_DELETE_CHILD,
        FILE_WRITE_ATTRIBUTES,
        ACCESS_SYSTEM_SECURITY,
    ] {
        let mut writable = expected();
        writable[2] = ace("S-1-5-4", GENERIC_READ | forbidden);
        assert!(!dacl_is_expected(true, &writable), "{forbidden:#x}");
    }
    let mut authenticated = expected();
    authenticated[2] = ace("S-1-5-11", GENERIC_READ | GENERIC_EXECUTE);
    assert!(!dacl_is_expected(true, &authenticated));
    let mut no_read = expected();
    no_read[2] = ace("S-1-5-4", GENERIC_EXECUTE);
    assert!(!dacl_is_expected(true, &no_read));
    let mut inherit_only = expected();
    inherit_only[0].inherit_only = true;
    assert!(!dacl_is_expected(true, &inherit_only));
    let mut deny = expected();
    deny[0].allow = false;
    assert!(!dacl_is_expected(true, &deny));
    let mut empty_mask = expected();
    empty_mask[1].mask = 0;
    assert!(!dacl_is_expected(true, &empty_mask));
}

#[cfg(target_os = "windows")]
#[test]
fn the_os_principal_is_the_current_user_sid() {
    let principal = os_principal().expect("principal");
    assert!(principal.starts_with("S-1-5-"), "{principal}");
}

#[cfg(unix)]
#[test]
fn the_os_principal_is_the_decimal_uid() {
    let principal = os_principal().expect("principal");
    assert!(principal.bytes().all(|byte| byte.is_ascii_digit()));
}

#[cfg(not(target_os = "windows"))]
#[test]
fn machine_attestation_keys_are_unsupported_off_windows() {
    let name = "Ellmgate-MAK-0123456789abcdef-89abcdef";
    assert_eq!(
        create_machine_key(name, false).err(),
        Some(MakError::Unsupported)
    );
    assert_eq!(
        sign_with_machine_key(name, MakStore::Software, &|_| true, b"m").err(),
        Some(MakError::Unsupported)
    );
    assert_eq!(
        delete_machine_key(name, MakStore::Software).err(),
        Some(MakError::Unsupported)
    );
}
