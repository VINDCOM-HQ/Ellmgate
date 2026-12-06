#[cfg(windows)]
pub const PROVIDER_KEY: u128 = 0x6c2f_1b7a_9d54_4e33_a1b0_5f9e_3c8d_7a30;
#[cfg(windows)]
pub const SUBLAYER_KEY: u128 = 0x6c2f_1b7a_9d54_4e33_a1b0_5f9e_3c8d_7a21;
#[cfg(windows)]
pub const SUBLAYER_WEIGHT: u16 = 0xffff;

pub const FWPM_ACTRL_ADD: u32 = 0x0000_0001;
pub const FWPM_ACTRL_ADD_LINK: u32 = 0x0000_0002;
pub const FWPM_ACTRL_READ: u32 = 0x0000_0080;

pub const RUNTIME_PRINCIPAL_ALIAS: &str = "IU";
pub const RUNTIME_PRINCIPAL_SID: &str = "S-1-5-4";

pub const PROVIDER_USER_RIGHTS: u32 = FWPM_ACTRL_READ;
pub const SUBLAYER_USER_RIGHTS: u32 = FWPM_ACTRL_ADD_LINK | FWPM_ACTRL_READ;
pub const FILTER_CONTAINER_USER_RIGHTS: u32 = FWPM_ACTRL_ADD;
pub const LAYER_USER_RIGHTS: u32 = FWPM_ACTRL_ADD_LINK;

pub fn owned_object_sddl(user_rights: u32) -> String {
    format!("O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;{user_rights:#x};;;{RUNTIME_PRINCIPAL_ALIAS})")
}

pub fn provider_sddl() -> String {
    owned_object_sddl(PROVIDER_USER_RIGHTS)
}

pub fn sublayer_sddl() -> String {
    owned_object_sddl(SUBLAYER_USER_RIGHTS)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ace {
    pub ace_type: String,
    pub flags: String,
    pub rights: u32,
    pub trustee: String,
}

impl Ace {
    fn is_allow(&self) -> bool {
        self.ace_type == "A"
    }

    fn is_inherited(&self) -> bool {
        has_flag(&self.flags, "ID")
    }

    fn applies_to_object(&self) -> bool {
        !has_flag(&self.flags, "IO")
    }

    fn is_runtime_principal(&self) -> bool {
        let trustee = self.trustee.trim();
        trustee.eq_ignore_ascii_case(RUNTIME_PRINCIPAL_ALIAS)
            || trustee.eq_ignore_ascii_case(RUNTIME_PRINCIPAL_SID)
    }
}

fn has_flag(flags: &str, wanted: &str) -> bool {
    flags
        .as_bytes()
        .chunks(2)
        .any(|pair| pair.eq_ignore_ascii_case(wanted.as_bytes()))
}

const RIGHT_CODES: &[(&str, u32)] = &[
    ("GA", 0x1000_0000),
    ("GR", 0x8000_0000),
    ("GW", 0x4000_0000),
    ("GX", 0x2000_0000),
    ("RC", 0x0002_0000),
    ("SD", 0x0001_0000),
    ("WD", 0x0004_0000),
    ("WO", 0x0008_0000),
    ("CC", 0x0000_0001),
    ("DC", 0x0000_0002),
    ("LC", 0x0000_0004),
    ("SW", 0x0000_0008),
    ("RP", 0x0000_0010),
    ("WP", 0x0000_0020),
    ("DT", 0x0000_0040),
    ("LO", 0x0000_0080),
    ("CR", 0x0000_0100),
    ("FA", 0x001f_01ff),
    ("FR", 0x0012_0089),
    ("FW", 0x0012_0116),
    ("FX", 0x0012_00a0),
    ("KA", 0x000f_003f),
    ("KR", 0x0002_0019),
    ("KW", 0x0002_0006),
    ("KX", 0x0002_0019),
];

pub fn parse_rights(raw: &str) -> Option<u32> {
    let value = raw.trim();
    if let Some(hex) = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
    {
        return u32::from_str_radix(hex, 16).ok();
    }
    if value.is_empty() || !value.len().is_multiple_of(2) || !value.is_ascii() {
        return None;
    }
    value.as_bytes().chunks(2).try_fold(0u32, |mask, pair| {
        RIGHT_CODES
            .iter()
            .find(|(code, _)| code.as_bytes().eq_ignore_ascii_case(pair))
            .map(|(_, bits)| mask | bits)
    })
}

fn dacl_section(sddl: &str) -> &str {
    let bytes = sddl.as_bytes();
    let mut depth = 0usize;
    let mut start: Option<usize> = None;
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b':' if depth == 0 && index > 0 => {
                let tag = bytes[index - 1];
                match (start, tag) {
                    (None, b'D') => start = Some(index + 1),
                    (Some(begin), b'O' | b'G' | b'S') => return &sddl[begin..index - 1],
                    _ => {}
                }
            }
            _ => {}
        }
    }
    start.map_or("", |begin| &sddl[begin..])
}

fn parse_ace(body: &str) -> Option<Ace> {
    let fields: Vec<&str> = body.split(';').collect();
    if fields.len() < 6 {
        return None;
    }
    Some(Ace {
        ace_type: fields[0].trim().to_ascii_uppercase(),
        flags: fields[1].trim().to_ascii_uppercase(),
        rights: parse_rights(fields[2])?,
        trustee: fields[5].trim().to_string(),
    })
}

pub fn parse_dacl_aces(sddl: &str) -> Vec<Ace> {
    dacl_section(sddl)
        .split('(')
        .skip(1)
        .filter_map(|chunk| chunk.split(')').next())
        .filter_map(parse_ace)
        .collect()
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum GrantPlan {
    AlreadyGranted,
    AddFresh,
    MergeIntoExisting,
}

pub fn plan_grant(dacl_sddl: &str, rights: u32) -> GrantPlan {
    let principal_aces: Vec<Ace> = parse_dacl_aces(dacl_sddl)
        .into_iter()
        .filter(|ace| ace.is_allow() && ace.is_runtime_principal())
        .collect();
    let effective = principal_aces
        .iter()
        .filter(|ace| ace.applies_to_object())
        .fold(0u32, |mask, ace| mask | ace.rights);
    if effective & rights == rights {
        return GrantPlan::AlreadyGranted;
    }
    if principal_aces.iter().any(|ace| !ace.is_inherited()) {
        GrantPlan::MergeIntoExisting
    } else {
        GrantPlan::AddFresh
    }
}

pub fn grant_recorded(previously_recorded: bool, plan: GrantPlan) -> bool {
    previously_recorded || plan == GrantPlan::AddFresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sublayer_descriptor_grants_users_link_and_read_only() {
        let sddl = sublayer_sddl();
        assert_eq!(sddl, "O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x82;;;IU)");
        let user_aces: Vec<Ace> = parse_dacl_aces(&sddl)
            .into_iter()
            .filter(|ace| ace.is_runtime_principal())
            .collect();
        assert_eq!(user_aces.len(), 1);
        assert_eq!(user_aces[0].rights, FWPM_ACTRL_ADD_LINK | FWPM_ACTRL_READ);
    }

    #[test]
    fn user_rights_never_include_ownership_dacl_delete_or_write() {
        let forbidden = 0x0001_0000 | 0x0004_0000 | 0x0008_0000 | 0x1000_0000 | 0x4000_0000 | 0x400;
        for rights in [
            SUBLAYER_USER_RIGHTS,
            PROVIDER_USER_RIGHTS,
            FILTER_CONTAINER_USER_RIGHTS,
            LAYER_USER_RIGHTS,
        ] {
            assert_eq!(rights & forbidden, 0);
        }
    }

    #[test]
    fn provider_descriptor_is_read_only_for_users() {
        let aces = parse_dacl_aces(&provider_sddl());
        let user = aces.iter().find(|ace| ace.is_runtime_principal());
        assert_eq!(user.map(|ace| ace.rights), Some(FWPM_ACTRL_READ));
    }

    #[test]
    fn descriptors_are_protected_from_inheritance() {
        assert!(sublayer_sddl().contains("D:P("));
        assert!(provider_sddl().contains("D:P("));
    }

    #[test]
    fn parses_hex_and_letter_rights() {
        assert_eq!(parse_rights("0x82"), Some(0x82));
        assert_eq!(parse_rights("DCLO"), Some(0x82));
        assert_eq!(parse_rights("CC"), Some(0x1));
        assert_eq!(parse_rights("GA"), Some(0x1000_0000));
        assert_eq!(parse_rights("ZZ"), None);
        assert_eq!(parse_rights("C"), None);
        assert_eq!(parse_rights(""), None);
    }

    #[test]
    fn dacl_section_ignores_owner_group_and_sacl() {
        let sddl = "O:BAG:SYD:(A;;GA;;;BA)S:(AU;SA;GA;;;WD)";
        let aces = parse_dacl_aces(sddl);
        assert_eq!(aces.len(), 1);
        assert_eq!(aces[0].trustee, "BA");
    }

    #[test]
    fn plan_adds_fresh_when_users_have_no_entry() {
        let dacl = "D:AI(A;ID;GA;;;BA)(A;ID;0x50;;;WD)";
        assert_eq!(plan_grant(dacl, FWPM_ACTRL_ADD), GrantPlan::AddFresh);
    }

    #[test]
    fn plan_detects_an_existing_grant_in_letter_form() {
        let dacl = "D:AI(A;ID;GA;;;BA)(A;;CC;;;IU)";
        assert_eq!(plan_grant(dacl, FWPM_ACTRL_ADD), GrantPlan::AlreadyGranted);
    }

    #[test]
    fn plan_detects_an_existing_grant_by_numeric_sid() {
        let dacl = "D:(A;;0x2;;;S-1-5-4)";
        assert_eq!(
            plan_grant(dacl, FWPM_ACTRL_ADD_LINK),
            GrantPlan::AlreadyGranted
        );
    }

    #[test]
    fn plan_merges_when_users_have_a_different_explicit_entry() {
        let dacl = "D:(A;;0x80;;;IU)";
        assert_eq!(
            plan_grant(dacl, FWPM_ACTRL_ADD),
            GrantPlan::MergeIntoExisting
        );
    }

    #[test]
    fn inherit_only_and_deny_entries_do_not_count_as_granted() {
        assert_eq!(
            plan_grant("D:(A;OIIO;0x1;;;IU)", FWPM_ACTRL_ADD),
            GrantPlan::MergeIntoExisting
        );
        assert_eq!(
            plan_grant("D:(D;;0x1;;;IU)", FWPM_ACTRL_ADD),
            GrantPlan::AddFresh
        );
    }

    #[test]
    fn inherited_user_entries_without_the_right_lead_to_a_fresh_add() {
        assert_eq!(
            plan_grant("D:AI(A;ID;0x80;;;IU)", FWPM_ACTRL_ADD),
            GrantPlan::AddFresh
        );
    }

    #[test]
    fn everyone_open_and_classify_does_not_satisfy_add() {
        let engine_default = "D:(A;;GA;;;BA)(A;;GRGWGX;;;NO)(A;;0x50;;;WD)";
        assert_eq!(
            plan_grant(engine_default, FWPM_ACTRL_ADD),
            GrantPlan::AddFresh
        );
    }

    #[test]
    fn only_grants_we_added_are_recorded_for_removal() {
        assert!(grant_recorded(false, GrantPlan::AddFresh));
        assert!(!grant_recorded(false, GrantPlan::AlreadyGranted));
        assert!(!grant_recorded(false, GrantPlan::MergeIntoExisting));
        assert!(grant_recorded(true, GrantPlan::AlreadyGranted));
    }
}
