#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum AccountKind {
    Offline,
    Online,
}

#[cfg(windows)]
pub const GROUP_NAME: &str = "Ellmgate Sandbox Users";
#[cfg(windows)]
pub const GROUP_COMMENT: &str = "Accounts the Ellmgate sandbox runs workspace commands as";
#[cfg(windows)]
pub const ACCOUNT_COMMENT: &str =
    "Runs Ellmgate workspace-mode commands; created by ellmgate-sandbox install-account";
#[cfg(windows)]
pub const ACCOUNTS_KEY_PATH: &str = "SOFTWARE\\Ellmgate\\Sandbox\\Accounts";
#[cfg(windows)]
pub const INSTALLED_VALUE: &str = "Installed";
#[cfg(windows)]
pub const LOGON_LIST_KEY_PATH: &str =
    "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList";
pub const PASSWORD_LENGTH: usize = 24;
pub const EXIT_NOT_INSTALLED: i32 = 4;

impl AccountKind {
    pub const ALL: [AccountKind; 2] = [AccountKind::Offline, AccountKind::Online];

    pub fn user_name(self) -> &'static str {
        match self {
            AccountKind::Offline => "EllmgateSbxOffline",
            AccountKind::Online => "EllmgateSbxOnline",
        }
    }

    #[cfg(windows)]
    pub fn credential_value(self) -> &'static str {
        match self {
            AccountKind::Offline => "OfflineCredential",
            AccountKind::Online => "OnlineCredential",
        }
    }

    pub fn blocks_network(self) -> bool {
        matches!(self, AccountKind::Offline)
    }
}

const UPPER: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER: &[u8] = b"abcdefghijkmnopqrstuvwxyz";
const DIGITS: &[u8] = b"23456789";
const SYMBOLS: &[u8] = b"!#%+-=?@^_~";

fn pick(class: &[u8], byte: u8) -> char {
    char::from(class[usize::from(byte) % class.len()])
}

pub fn password_from(random: &[u8; PASSWORD_LENGTH * 2]) -> String {
    let classes: [&[u8]; 4] = [UPPER, LOWER, DIGITS, SYMBOLS];
    let all: Vec<u8> = classes
        .iter()
        .flat_map(|class| class.iter().copied())
        .collect();
    let mut chars: Vec<char> = (0..PASSWORD_LENGTH)
        .map(|index| match classes.get(index) {
            Some(class) => pick(class, random[index]),
            None => pick(&all, random[index]),
        })
        .collect();
    for index in (1..PASSWORD_LENGTH).rev() {
        let swap = usize::from(random[PASSWORD_LENGTH + index]) % (index + 1);
        chars.swap(index, swap);
    }
    chars.into_iter().collect()
}

pub fn credential_key_sddl(group_sid: &str) -> String {
    format!("D:P(D;OICI;KA;;;{group_sid})(A;OICI;KA;;;SY)(A;OICI;KA;;;BA)(A;OICI;KR;;;IU)")
}

pub fn offline_filter_key(layer_index: u8) -> u128 {
    0x6e1c_57a0_93d4_4b8e_9a51_0e11_3a7c_0000 | u128::from(layer_index)
}

pub const OFFLINE_FILTER_LAYERS: u8 = 4;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct AccountStatus {
    pub marker: bool,
    pub offline_user: bool,
    pub online_user: bool,
    pub credentials_readable: bool,
}

impl AccountStatus {
    pub fn ready(self) -> bool {
        self.marker && self.offline_user && self.online_user && self.credentials_readable
    }

    pub fn report(self) -> String {
        let yes = |flag: bool| if flag { "yes" } else { "no" };
        let next = if self.ready() {
            String::new()
        } else {
            String::from(
                "\nnext step: an administrator runs `ellmgate-sandbox.exe install-account` from an elevated prompt",
            )
        };
        format!(
            "marker: {}\noffline account: {}\nonline account: {}\ncredentials readable: {}\nready: {}{next}",
            yes(self.marker),
            yes(self.offline_user),
            yes(self.online_user),
            yes(self.credentials_readable),
            yes(self.ready()),
        )
    }
}

pub fn request_lines(argv: &[String]) -> Option<String> {
    if argv.iter().any(|arg| arg.contains('\0')) {
        return None;
    }
    Some(argv.join("\0"))
}

pub fn parse_request(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\0').map(str::to_string).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn random(seed: u8) -> [u8; PASSWORD_LENGTH * 2] {
        std::array::from_fn(|index| {
            seed.wrapping_mul(31)
                .wrapping_add((index as u8).wrapping_mul(17))
        })
    }

    #[test]
    fn a_password_has_every_character_class_and_the_full_length() {
        for seed in 0..=255u8 {
            let password = password_from(&random(seed));
            assert_eq!(password.chars().count(), PASSWORD_LENGTH);
            assert!(
                password.chars().any(|c| c.is_ascii_uppercase()),
                "{password}"
            );
            assert!(
                password.chars().any(|c| c.is_ascii_lowercase()),
                "{password}"
            );
            assert!(password.chars().any(|c| c.is_ascii_digit()), "{password}");
            assert!(
                password.chars().any(|c| SYMBOLS.contains(&(c as u8))),
                "{password}"
            );
        }
    }

    #[test]
    fn different_randomness_gives_different_passwords() {
        assert_ne!(password_from(&random(1)), password_from(&random(2)));
    }

    #[test]
    fn account_names_fit_the_local_account_limit_and_differ() {
        for kind in AccountKind::ALL {
            assert!(kind.user_name().len() <= 20, "{kind:?}");
        }
        assert_ne!(
            AccountKind::Offline.user_name(),
            AccountKind::Online.user_name()
        );
        assert!(AccountKind::Offline.blocks_network());
        assert!(!AccountKind::Online.blocks_network());
    }

    #[test]
    fn the_credential_key_denies_the_sandbox_accounts_before_it_lets_interactive_users_read() {
        let sddl = credential_key_sddl("S-1-5-21-1-2-3-1001");
        assert!(sddl.starts_with("D:P(D;OICI;KA;;;S-1-5-21-1-2-3-1001)"));
        assert!(sddl.contains("(A;OICI;KR;;;IU)"));
        assert!(!sddl.contains(";KA;;;IU"));
        assert!(!sddl.contains("WD"));
    }

    #[test]
    fn each_offline_filter_has_its_own_stable_key() {
        let keys: Vec<u128> = (0..OFFLINE_FILTER_LAYERS).map(offline_filter_key).collect();
        for (index, key) in keys.iter().enumerate() {
            assert!(!keys[index + 1..].contains(key));
        }
        assert_eq!(offline_filter_key(2), offline_filter_key(2));
    }

    #[test]
    fn the_status_report_names_the_step_to_take_until_everything_is_ready() {
        let missing = AccountStatus {
            marker: true,
            offline_user: true,
            online_user: false,
            credentials_readable: true,
        };
        assert!(!missing.ready());
        assert!(missing.report().contains("install-account"));
        let ready = AccountStatus {
            online_user: true,
            ..missing
        };
        assert!(ready.ready());
        assert!(ready.report().ends_with("ready: yes"));
    }

    #[test]
    fn a_launch_request_round_trips_and_refuses_nul_bytes() {
        let argv = vec![
            String::from("--mode"),
            String::from("workspace"),
            String::from("--"),
            String::from("echo a b"),
        ];
        let text = request_lines(&argv).expect("request");
        assert_eq!(parse_request(&text), argv);
        assert!(request_lines(&[String::from("a\0b")]).is_none());
        assert!(parse_request("").is_empty());
    }
}
