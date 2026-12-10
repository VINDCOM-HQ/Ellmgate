#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum PrivilegeKind {
    SystemAccount,
    ServiceAccount,
    Administrators,
    FullToken,
    HighIntegrity,
    PrivilegedGroup,
    PrivilegedRight,
    Root,
    Capabilities,
    UsernsRoot,
    Undetermined,
    UnsupportedOs,
    Elevatable,
    SilentElevation,
    RootEquivalentGroup,
}

impl PrivilegeKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SystemAccount => "system_account",
            Self::ServiceAccount => "service_account",
            Self::Administrators => "administrators",
            Self::FullToken => "full_token",
            Self::HighIntegrity => "high_integrity",
            Self::PrivilegedGroup => "privileged_group",
            Self::PrivilegedRight => "privileged_right",
            Self::Root => "root",
            Self::Capabilities => "capabilities",
            Self::UsernsRoot => "userns_root",
            Self::Undetermined => "undetermined",
            Self::UnsupportedOs => "unsupported_os",
            Self::Elevatable => "elevatable",
            Self::SilentElevation => "silent_elevation",
            Self::RootEquivalentGroup => "root_equivalent_group",
        }
    }

    pub const fn elevates(self) -> bool {
        !matches!(
            self,
            Self::Elevatable | Self::SilentElevation | Self::RootEquivalentGroup
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Privilege {
    pub elevated: bool,
    pub kinds: Vec<PrivilegeKind>,
}

impl Privilege {
    fn from_kinds(mut kinds: Vec<PrivilegeKind>) -> Self {
        kinds.sort();
        kinds.dedup();
        Self {
            elevated: kinds.iter().any(|kind| kind.elevates()),
            kinds,
        }
    }

    pub fn undetermined() -> Self {
        Self::from_kinds(vec![PrivilegeKind::Undetermined])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ElevationType {
    Default,
    Full,
    Limited,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenGroup {
    pub sid: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsFacts {
    pub user_sid: String,
    pub groups: Vec<TokenGroup>,
    pub elevation_type: ElevationType,
    pub token_elevated: bool,
    pub integrity_rid: Option<u32>,
    pub privileges: Vec<u32>,
    pub silent_elevation: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnixFacts {
    pub uids: Vec<u32>,
    pub capabilities: Vec<u64>,
    pub user_namespace: bool,
    pub group_names: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Facts {
    Windows(WindowsFacts),
    Unix(UnixFacts),
    Unsupported,
    Failed,
}

pub const SYSTEM_SID: &str = "S-1-5-18";
pub const LOCAL_SERVICE_SID: &str = "S-1-5-19";
pub const NETWORK_SERVICE_SID: &str = "S-1-5-20";
pub const SERVICE_GROUP_SID: &str = "S-1-5-6";
pub const ADMINISTRATORS_SID: &str = "S-1-5-32-544";
pub const PRIVILEGED_GROUP_SIDS: [&str; 5] = [
    "S-1-5-32-551",
    "S-1-5-32-549",
    "S-1-5-32-548",
    "S-1-5-32-550",
    "S-1-5-32-578",
];
pub const HIGH_INTEGRITY_RID: u32 = 0x3000;
pub const PRIVILEGED_RIGHTS: [u32; 12] = [20, 17, 18, 9, 10, 29, 3, 7, 2, 28, 8, 32];
pub const ROOT_EQUIVALENT_GROUPS: [&str; 3] = ["docker", "lxd", "disk"];

fn enabled_group(facts: &WindowsFacts, sid: &str) -> bool {
    facts
        .groups
        .iter()
        .any(|group| group.enabled && group.sid == sid)
}

fn present_group(facts: &WindowsFacts, sid: &str) -> bool {
    facts.groups.iter().any(|group| group.sid == sid)
}

fn windows_kinds(facts: &WindowsFacts) -> Vec<PrivilegeKind> {
    let checks = [
        (
            [SYSTEM_SID, LOCAL_SERVICE_SID, NETWORK_SERVICE_SID].contains(&facts.user_sid.as_str()),
            PrivilegeKind::SystemAccount,
        ),
        (
            enabled_group(facts, SERVICE_GROUP_SID),
            PrivilegeKind::ServiceAccount,
        ),
        (
            enabled_group(facts, ADMINISTRATORS_SID),
            PrivilegeKind::Administrators,
        ),
        (
            facts.elevation_type == ElevationType::Full || facts.token_elevated,
            PrivilegeKind::FullToken,
        ),
        (
            facts
                .integrity_rid
                .is_none_or(|rid| rid >= HIGH_INTEGRITY_RID),
            PrivilegeKind::HighIntegrity,
        ),
        (
            PRIVILEGED_GROUP_SIDS
                .iter()
                .any(|sid| enabled_group(facts, sid)),
            PrivilegeKind::PrivilegedGroup,
        ),
        (
            facts
                .privileges
                .iter()
                .any(|luid| PRIVILEGED_RIGHTS.contains(luid)),
            PrivilegeKind::PrivilegedRight,
        ),
        (
            facts.elevation_type == ElevationType::Limited
                || (facts.elevation_type != ElevationType::Full
                    && present_group(facts, ADMINISTRATORS_SID)
                    && !enabled_group(facts, ADMINISTRATORS_SID)),
            PrivilegeKind::Elevatable,
        ),
        (
            facts.silent_elevation == Some(true),
            PrivilegeKind::SilentElevation,
        ),
        (
            facts.elevation_type == ElevationType::Unknown,
            PrivilegeKind::Undetermined,
        ),
    ];
    checks
        .into_iter()
        .filter(|(hit, _)| *hit)
        .map(|(_, kind)| kind)
        .collect()
}

fn unix_kinds(facts: &UnixFacts) -> Vec<PrivilegeKind> {
    let root = facts.uids.is_empty() || facts.uids.contains(&0);
    let checks = [
        (root && !facts.user_namespace, PrivilegeKind::Root),
        (root && facts.user_namespace, PrivilegeKind::UsernsRoot),
        (
            facts.capabilities.iter().any(|bits| *bits != 0),
            PrivilegeKind::Capabilities,
        ),
        (
            facts
                .group_names
                .iter()
                .any(|name| ROOT_EQUIVALENT_GROUPS.contains(&name.as_str())),
            PrivilegeKind::RootEquivalentGroup,
        ),
    ];
    checks
        .into_iter()
        .filter(|(hit, _)| *hit)
        .map(|(_, kind)| kind)
        .collect()
}

pub fn classify(facts: &Facts) -> Privilege {
    let kinds = match facts {
        Facts::Windows(facts) => windows_kinds(facts),
        Facts::Unix(facts) => unix_kinds(facts),
        Facts::Unsupported => vec![PrivilegeKind::UnsupportedOs],
        Facts::Failed => vec![PrivilegeKind::Undetermined],
    };
    Privilege::from_kinds(kinds)
}

pub fn parse_proc_status(status: &str) -> Option<(Vec<u32>, Vec<u64>, Vec<u32>)> {
    let field = |name: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(name)?.strip_prefix(':'))
            .map(str::trim)
    };
    let uids: Vec<u32> = field("Uid")?
        .split_whitespace()
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    if uids.len() != 4 {
        return None;
    }
    let capabilities: Vec<u64> = ["CapEff", "CapPrm", "CapAmb"]
        .into_iter()
        .map(|name| field(name).and_then(|value| u64::from_str_radix(value, 16).ok()))
        .collect::<Option<_>>()?;
    let groups: Vec<u32> = field("Groups")
        .unwrap_or_default()
        .split_whitespace()
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    Some((uids, capabilities, groups))
}

pub fn initial_user_namespace(uid_map: &str) -> bool {
    let mapped: Vec<Vec<&str>> = uid_map
        .lines()
        .map(|line| line.split_whitespace().collect())
        .filter(|fields: &Vec<&str>| !fields.is_empty())
        .collect();
    matches!(mapped.as_slice(), [only] if only.as_slice() == ["0", "0", "4294967295"])
}

pub fn group_names(etc_group: &str, gids: &[u32]) -> Vec<String> {
    etc_group
        .lines()
        .filter_map(|line| {
            let mut fields = line.split(':');
            let name = fields.next()?;
            let gid: u32 = fields.nth(1)?.parse().ok()?;
            gids.contains(&gid).then(|| name.to_string())
        })
        .collect()
}

pub fn inspect() -> Privilege {
    classify(&platform::facts())
}

#[cfg(target_os = "windows")]
#[path = "privilege_windows.rs"]
mod platform;

#[cfg(target_os = "linux")]
mod platform {
    use super::{Facts, UnixFacts, group_names, initial_user_namespace, parse_proc_status};

    pub(super) fn facts() -> Facts {
        let Ok(status) = std::fs::read_to_string("/proc/self/status") else {
            return Facts::Failed;
        };
        let Some((uids, capabilities, gids)) = parse_proc_status(&status) else {
            return Facts::Failed;
        };
        let Ok(uid_map) = std::fs::read_to_string("/proc/self/uid_map") else {
            return Facts::Failed;
        };
        let names = std::fs::read_to_string("/etc/group")
            .map(|file| group_names(&file, &gids))
            .unwrap_or_default();
        Facts::Unix(UnixFacts {
            uids,
            capabilities,
            user_namespace: !initial_user_namespace(&uid_map),
            group_names: names,
        })
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{Facts, UnixFacts};

    pub(super) fn facts() -> Facts {
        let real = rustix::process::getuid().as_raw();
        let effective = rustix::process::geteuid().as_raw();
        Facts::Unix(UnixFacts {
            uids: vec![real, effective],
            capabilities: Vec::new(),
            user_namespace: false,
            group_names: Vec::new(),
        })
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
mod platform {
    use super::Facts;

    pub(super) fn facts() -> Facts {
        Facts::Unsupported
    }
}

#[cfg(test)]
#[path = "privilege_tests.rs"]
mod tests;
