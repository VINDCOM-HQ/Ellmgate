#[cfg(any(windows, test))]
pub mod naming {
    pub const MAX_NAME_LEN: usize = 64;

    pub const PREFIX: &str = "ellmgate-sandbox-";

    pub fn base32_encode(bytes: &[u8]) -> String {
        const ALPHA: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
        let mut out = String::with_capacity(bytes.len() * 8 / 5 + 1);
        let mut buffer: u64 = 0;
        let mut bits: u32 = 0;
        for &b in bytes {
            buffer = (buffer << 8) | (b as u64);
            bits += 8;
            while bits >= 5 {
                bits -= 5;
                let idx = ((buffer >> bits) & 0x1f) as usize;
                out.push(ALPHA[idx] as char);
            }
        }
        if bits > 0 {
            let idx = ((buffer << (5 - bits)) & 0x1f) as usize;
            out.push(ALPHA[idx] as char);
        }
        out
    }

    pub fn format_name(pid: u32, entropy: &[u8]) -> String {
        format!("{}{pid}-{}", PREFIX, base32_encode(entropy))
    }

    pub fn is_valid_name(name: &str) -> bool {
        if name.is_empty() || name.len() > MAX_NAME_LEN {
            return false;
        }
        let mut chars = name.chars();
        let first = match chars.next() {
            Some(c) => c,
            None => return false,
        };
        if !first.is_ascii_alphanumeric() {
            return false;
        }
        name.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    }
}

#[cfg(windows)]
mod win {
    use super::naming;
    use crate::launch_plan::NetworkCapability;
    use anyhow::{bail, Context, Result};
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Isolation::{
        CreateAppContainerProfile, DeleteAppContainerProfile,
    };
    use windows::Win32::Security::{
        WinCapabilityInternetClientSid, WinCapabilityPrivateNetworkClientServerSid, PSID,
        SID_AND_ATTRIBUTES, WELL_KNOWN_SID_TYPE,
    };
    use windows::Win32::System::SystemServices::SE_GROUP_ENABLED;

    pub fn generate_profile_name() -> String {
        let pid = std::process::id();
        let mut rnd = [0u8; 8];
        let ok = unsafe {
            windows::Win32::Security::Authentication::Identity::RtlGenRandom(
                rnd.as_mut_ptr() as *mut _,
                rnd.len() as u32,
            )
        };
        if !ok.as_bool() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(pid as u64);
            for (i, b) in now.to_le_bytes().iter().enumerate().take(8) {
                rnd[i] = *b;
            }
        }
        naming::format_name(pid, &rnd)
    }

    fn to_utf16(s: &str) -> Vec<u16> {
        OsString::from(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub struct OwnedSid(PSID);

    impl OwnedSid {
        pub fn as_psid(&self) -> PSID {
            self.0
        }
    }

    impl Drop for OwnedSid {
        fn drop(&mut self) {
            if !self.0 .0.is_null() {
                unsafe {
                    let _ = LocalFree(HLOCAL(self.0 .0));
                }
            }
        }
    }

    unsafe impl Send for OwnedSid {}
    unsafe impl Sync for OwnedSid {}

    pub struct AppContainerProfile {
        name: Vec<u16>,
        sid: OwnedSid,
    }

    impl AppContainerProfile {
        pub fn create(name: &str) -> Result<Self> {
            if !naming::is_valid_name(name) {
                bail!("invalid AppContainer profile name");
            }
            let name_utf16 = to_utf16(name);
            let display = to_utf16(name);
            let description = to_utf16(name);

            let first_try = create_profile_raw(&name_utf16, &display, &description);
            let sid = match first_try {
                Ok(sid) => sid,
                Err(e) => {
                    let is_already_exists = e
                        .downcast_ref::<windows::core::Error>()
                        .map(|win_err| win_err.code().0 as u32 == 0x800700B7)
                        .unwrap_or(false);
                    if !is_already_exists {
                        return Err(e);
                    }
                    unsafe {
                        let _ = DeleteAppContainerProfile(PCWSTR(name_utf16.as_ptr()));
                    }
                    create_profile_raw(&name_utf16, &display, &description)
                        .context("CreateAppContainerProfile retry failed")?
                }
            };

            Ok(Self {
                name: name_utf16,
                sid,
            })
        }

        pub fn sid(&self) -> PSID {
            self.sid.as_psid()
        }
    }

    impl Drop for AppContainerProfile {
        fn drop(&mut self) {
            unsafe {
                let _ = DeleteAppContainerProfile(PCWSTR(self.name.as_ptr()));
            }
        }
    }

    fn create_profile_raw(
        name_utf16: &[u16],
        display_utf16: &[u16],
        description_utf16: &[u16],
    ) -> Result<OwnedSid> {
        let sid = unsafe {
            CreateAppContainerProfile(
                PCWSTR(name_utf16.as_ptr()),
                PCWSTR(display_utf16.as_ptr()),
                PCWSTR(description_utf16.as_ptr()),
                None,
            )
            .context("CreateAppContainerProfile failed")?
        };
        if sid.0.is_null() {
            bail!("CreateAppContainerProfile returned NULL SID");
        }
        Ok(OwnedSid(sid))
    }

    fn well_known(capability: NetworkCapability) -> WELL_KNOWN_SID_TYPE {
        match capability {
            NetworkCapability::InternetClient => WinCapabilityInternetClientSid,
            NetworkCapability::PrivateNetworkClientServer => {
                WinCapabilityPrivateNetworkClientServerSid
            }
        }
    }

    pub fn network_capability_sids(capabilities: &[NetworkCapability]) -> Result<Vec<Vec<u8>>> {
        capabilities
            .iter()
            .map(|capability| crate::token::well_known_sid(well_known(*capability)))
            .collect()
    }

    fn enabled(sid: PSID) -> SID_AND_ATTRIBUTES {
        SID_AND_ATTRIBUTES {
            Sid: sid,
            Attributes: SE_GROUP_ENABLED as u32,
        }
    }

    pub fn capability_entries(
        sids: &[crate::write_grant::WriteSid],
        network: &[Vec<u8>],
    ) -> Vec<SID_AND_ATTRIBUTES> {
        sids.iter()
            .map(|sid| enabled(sid.capability_psid()))
            .chain(
                network
                    .iter()
                    .map(|sid| enabled(PSID(sid.as_ptr() as *mut _))),
            )
            .collect()
    }
}

#[cfg(windows)]
pub use win::{
    capability_entries, generate_profile_name, network_capability_sids, AppContainerProfile,
};

#[cfg(test)]
mod tests {
    use super::naming::*;

    #[test]
    fn base32_encode_deterministic() {
        let a = base32_encode(&[0, 1, 2, 3, 4]);
        let b = base32_encode(&[0, 1, 2, 3, 4]);
        assert_eq!(a, b);
    }

    #[test]
    fn base32_encode_empty() {
        assert_eq!(base32_encode(&[]), "");
    }

    #[test]
    fn base32_encode_known_vectors() {
        assert_eq!(base32_encode(&[0xff, 0xff, 0xff, 0xff, 0xff]).len(), 8);
        assert_eq!(base32_encode(&[0x00]).len(), 2);
        assert_eq!(base32_encode(&[0xff]).len(), 2);
    }

    #[test]
    fn base32_encode_uses_safe_alphabet() {
        for i in 0..=255u8 {
            let s = base32_encode(&[i]);
            for c in s.chars() {
                assert!(
                    c.is_ascii_digit() || c.is_ascii_lowercase(),
                    "unexpected char {c:?} in base32({i:#x})"
                );
            }
        }
    }

    #[test]
    fn format_name_has_prefix() {
        let n = format_name(1234, &[0xaa, 0xbb, 0xcc, 0xdd]);
        assert!(n.starts_with(PREFIX));
        assert!(n.contains("1234"));
    }

    #[test]
    fn format_name_stays_under_max_len() {
        let n = format_name(u32::MAX, &[0xff; 8]);
        assert!(n.len() <= MAX_NAME_LEN, "{} ({})", n, n.len());
    }

    #[test]
    fn format_name_is_valid_name() {
        for pid in [1, 100, 65535, 1_000_000, u32::MAX] {
            let n = format_name(pid, &[1, 2, 3, 4, 5, 6, 7, 8]);
            assert!(is_valid_name(&n), "generated name failed validation: {n}");
        }
    }

    #[test]
    fn is_valid_name_accepts_good_values() {
        assert!(is_valid_name("ellmgate-sandbox-42-abc123"));
        assert!(is_valid_name("App.Container.Profile"));
        assert!(is_valid_name("a"));
    }

    #[test]
    fn is_valid_name_rejects_empty() {
        assert!(!is_valid_name(""));
    }

    #[test]
    fn is_valid_name_rejects_too_long() {
        let long = "a".repeat(65);
        assert!(!is_valid_name(&long));
    }

    #[test]
    fn is_valid_name_rejects_non_alnum_first() {
        assert!(!is_valid_name("-bad"));
        assert!(!is_valid_name(".bad"));
    }

    #[test]
    fn is_valid_name_rejects_bad_chars() {
        assert!(!is_valid_name("bad_name"));
        assert!(!is_valid_name("bad name"));
        assert!(!is_valid_name("bad/name"));
        assert!(!is_valid_name("bad\0name"));
        assert!(!is_valid_name("bad\nname"));
    }

    #[test]
    fn format_name_different_entropy_different_names() {
        let a = format_name(1000, &[1, 2, 3, 4]);
        let b = format_name(1000, &[4, 3, 2, 1]);
        assert_ne!(a, b);
    }
}
