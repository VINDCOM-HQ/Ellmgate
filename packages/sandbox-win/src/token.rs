use crate::args::Mode;
use crate::sid_bytes::sid_in_buffer;
use crate::win_security::{fill_random, merged_acl, SidGrant};
use crate::write_grant::WriteSid;
use anyhow::{bail, Context, Result};
use windows::Win32::Foundation::{CloseHandle, GENERIC_ALL, GENERIC_EXECUTE, GENERIC_READ, HANDLE};
use windows::Win32::Security::Authorization::{GRANT_ACCESS, TRUSTEE_IS_UNKNOWN};
use windows::Win32::Security::{
    CreateRestrictedToken, CreateWellKnownSid, GetTokenInformation, SetTokenInformation,
    TokenDefaultDacl, TokenLogonSid, TokenUser, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    WinWorldSid, CREATE_RESTRICTED_TOKEN_FLAGS, DISABLE_MAX_PRIVILEGE, NO_INHERITANCE, PSID,
    SID_AND_ATTRIBUTES, TOKEN_ACCESS_MASK, TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY,
    TOKEN_DEFAULT_DACL, TOKEN_DUPLICATE, TOKEN_ELEVATION, TOKEN_GROUPS, TOKEN_INFORMATION_CLASS,
    TOKEN_QUERY, TOKEN_USER, WELL_KNOWN_SID_TYPE, WRITE_RESTRICTED,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

pub struct TokenHandle(pub HANDLE);

unsafe impl Send for TokenHandle {}
unsafe impl Sync for TokenHandle {}

impl TokenHandle {
    pub fn raw(&self) -> HANDLE {
        self.0
    }
}

impl Drop for TokenHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub fn open_process_token(access: TOKEN_ACCESS_MASK) -> Result<TokenHandle> {
    let mut token: HANDLE = HANDLE::default();
    unsafe { OpenProcessToken(GetCurrentProcess(), access, &mut token) }
        .context("OpenProcessToken failed")?;
    if token.is_invalid() {
        bail!("OpenProcessToken returned invalid handle");
    }
    Ok(TokenHandle(token))
}

fn open_self_token() -> Result<TokenHandle> {
    open_process_token(TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT)
}

pub fn well_known_sid(sid_type: WELL_KNOWN_SID_TYPE) -> Result<Vec<u8>> {
    let mut size: u32 = 0;
    let _ = unsafe { CreateWellKnownSid(sid_type, None, PSID::default(), &mut size) };
    if size == 0 {
        bail!("CreateWellKnownSid: failed to discover size");
    }
    let mut buf = vec![0u8; size as usize];
    unsafe {
        CreateWellKnownSid(sid_type, None, PSID(buf.as_mut_ptr() as *mut _), &mut size)
            .context("CreateWellKnownSid failed")?;
    }
    Ok(buf)
}

mod plain_records {
    pub trait IntegerAndPointerFieldsOnly {}
}

pub trait PlainTokenRecord: plain_records::IntegerAndPointerFieldsOnly + Copy {}

impl plain_records::IntegerAndPointerFieldsOnly for TOKEN_USER {}
impl plain_records::IntegerAndPointerFieldsOnly for TOKEN_GROUPS {}
impl plain_records::IntegerAndPointerFieldsOnly for TOKEN_ELEVATION {}
impl plain_records::IntegerAndPointerFieldsOnly for TOKEN_DEFAULT_DACL {}
impl PlainTokenRecord for TOKEN_USER {}
impl PlainTokenRecord for TOKEN_GROUPS {}
impl PlainTokenRecord for TOKEN_ELEVATION {}
impl PlainTokenRecord for TOKEN_DEFAULT_DACL {}

pub fn read_token_record<T: PlainTokenRecord>(buffer: &[u8]) -> Result<T> {
    if buffer.len() < std::mem::size_of::<T>() {
        bail!("token information is shorter than its record");
    }
    Ok(unsafe { std::ptr::read_unaligned(buffer.as_ptr().cast::<T>()) })
}

pub fn token_record<T: PlainTokenRecord>(
    token: &TokenHandle,
    class: TOKEN_INFORMATION_CLASS,
) -> Result<T> {
    read_token_record(&token_information(token, class)?)
}

fn logon_sid_bytes(token: &TokenHandle) -> Result<Vec<u8>> {
    let buf = token_information(token, TokenLogonSid)?;
    let groups: TOKEN_GROUPS = read_token_record(&buf)?;
    if groups.GroupCount == 0 {
        bail!("TokenLogonSid returned zero groups");
    }
    let sid = groups.Groups[0].Sid;
    if sid.0.is_null() {
        bail!("TokenLogonSid returned a NULL SID");
    }
    sid_in_buffer(&buf, sid.0).context("reading the logon SID")
}

fn restriction_flags(mode: Mode) -> CREATE_RESTRICTED_TOKEN_FLAGS {
    match mode {
        Mode::Workspace => WRITE_RESTRICTED,
        Mode::Strict => WRITE_RESTRICTED | DISABLE_MAX_PRIVILEGE,
    }
}

const SHARED_RESTRICTING_SIDS: [WELL_KNOWN_SID_TYPE; 1] = [WinWorldSid];

fn entry(buf: &[u8]) -> SID_AND_ATTRIBUTES {
    SID_AND_ATTRIBUTES {
        Sid: PSID(buf.as_ptr() as *mut _),
        Attributes: 0,
    }
}

pub fn launch_sid_from(random: [u32; 4]) -> Vec<u8> {
    [1u8, 5, 0, 0, 0, 0, 0, 5]
        .into_iter()
        .chain(21u32.to_le_bytes())
        .chain(random.into_iter().flat_map(u32::to_le_bytes))
        .collect()
}

fn launch_sid() -> Result<Vec<u8>> {
    let mut random = [0u8; 16];
    fill_random(&mut random).context("RtlGenRandom failed for the per-launch SID")?;
    let words: [u32; 4] = std::array::from_fn(|index| {
        u32::from_le_bytes([
            random[index * 4],
            random[index * 4 + 1],
            random[index * 4 + 2],
            random[index * 4 + 3],
        ])
    });
    Ok(launch_sid_from(words))
}

pub const LOGON_SID_DEFAULT_ACCESS: u32 = GENERIC_READ.0 | GENERIC_EXECUTE.0;

pub fn create_restricted(mode: Mode, write_sids: &[WriteSid]) -> Result<TokenHandle> {
    let source = open_self_token()?;
    let launch = launch_sid()?;
    let admins = well_known_sid(WinBuiltinAdministratorsSid)?;
    let shared: Vec<Vec<u8>> = SHARED_RESTRICTING_SIDS
        .into_iter()
        .map(well_known_sid)
        .collect::<Result<_>>()?;
    let logon = logon_sid_bytes(&source)?;

    let sids_to_disable = [entry(&admins)];
    let sids_to_restrict: Vec<SID_AND_ATTRIBUTES> = shared
        .iter()
        .map(|buf| entry(buf))
        .chain(std::iter::once(entry(&logon)))
        .chain(std::iter::once(entry(&launch)))
        .chain(write_sids.iter().map(|sid| SID_AND_ATTRIBUTES {
            Sid: sid.restricting_psid(),
            Attributes: 0,
        }))
        .collect();

    let mut restricted: HANDLE = HANDLE::default();
    unsafe {
        CreateRestrictedToken(
            source.raw(),
            restriction_flags(mode),
            Some(&sids_to_disable),
            None,
            Some(sids_to_restrict.as_slice()),
            &mut restricted,
        )
        .context("CreateRestrictedToken failed")?;
    }
    if restricted.is_invalid() {
        bail!("CreateRestrictedToken returned invalid handle");
    }
    let token = TokenHandle(restricted);
    let user = user_sid_bytes(&source)?;
    let system = well_known_sid(WinLocalSystemSid)?;
    set_default_dacl(
        &token,
        &[
            (&user, GENERIC_ALL.0),
            (&system, GENERIC_ALL.0),
            (&launch, GENERIC_ALL.0),
            (&logon, LOGON_SID_DEFAULT_ACCESS),
        ],
    )?;
    Ok(token)
}

fn token_information(token: &TokenHandle, class: TOKEN_INFORMATION_CLASS) -> Result<Vec<u8>> {
    let mut size: u32 = 0;
    let _ = unsafe { GetTokenInformation(token.raw(), class, None, 0, &mut size) };
    if size == 0 {
        bail!("GetTokenInformation: failed to discover size");
    }
    let mut buf = vec![0u8; size as usize];
    unsafe {
        GetTokenInformation(
            token.raw(),
            class,
            Some(buf.as_mut_ptr().cast()),
            size,
            &mut size,
        )
    }
    .context("GetTokenInformation failed")?;
    Ok(buf)
}

fn user_sid_bytes(token: &TokenHandle) -> Result<Vec<u8>> {
    let buf = token_information(token, TokenUser)?;
    let user: TOKEN_USER = read_token_record(&buf)?;
    if user.User.Sid.0.is_null() {
        bail!("TokenUser returned a NULL SID");
    }
    sid_in_buffer(&buf, user.User.Sid.0).context("reading the user SID")
}

fn set_default_dacl(token: &TokenHandle, trustees: &[(&Vec<u8>, u32)]) -> Result<()> {
    let grants: Vec<SidGrant<'_>> = trustees
        .iter()
        .map(|(sid, access)| SidGrant {
            sid: sid.as_slice(),
            access: *access,
            mode: GRANT_ACCESS,
            inheritance: NO_INHERITANCE,
            trustee_type: TRUSTEE_IS_UNKNOWN,
        })
        .collect();
    let acl = merged_acl(&grants, None).context("SetEntriesInAclW (default DACL) failed")?;
    let dacl = TOKEN_DEFAULT_DACL {
        DefaultDacl: acl.raw().cast_mut(),
    };
    unsafe {
        SetTokenInformation(
            token.raw(),
            TokenDefaultDacl,
            std::ptr::from_ref(&dacl).cast(),
            std::mem::size_of::<TOKEN_DEFAULT_DACL>() as u32,
        )
    }
    .context("SetTokenInformation(TokenDefaultDacl) failed")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use windows::Win32::Security::{TokenSandBoxInert, SANDBOX_INERT};

    #[test]
    fn both_modes_restrict_writes_and_only_strict_drops_every_privilege() {
        for mode in [Mode::Workspace, Mode::Strict] {
            assert!(restriction_flags(mode).contains(WRITE_RESTRICTED));
        }
        assert!(!restriction_flags(Mode::Workspace).contains(DISABLE_MAX_PRIVILEGE));
        assert!(restriction_flags(Mode::Strict).contains(DISABLE_MAX_PRIVILEGE));
    }

    fn sandbox_inert(token: &TokenHandle) -> u32 {
        let buf = token_information(token, TokenSandBoxInert).expect("TokenSandBoxInert");
        u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]])
    }

    #[test]
    fn no_mode_lets_the_command_skip_application_control() {
        for mode in [Mode::Workspace, Mode::Strict] {
            assert!(!restriction_flags(mode).contains(SANDBOX_INERT));
            let token = create_restricted(mode, &[]).expect("token creation should succeed");
            assert_eq!(sandbox_inert(&token), 0, "{mode:?}");
        }
    }

    #[test]
    fn no_group_that_ordinary_folders_let_write_is_a_restricting_sid() {
        assert_eq!(SHARED_RESTRICTING_SIDS, [WinWorldSid]);
    }

    fn default_dacl_entries(token: &TokenHandle) -> Vec<(Vec<u8>, u32)> {
        use windows::Win32::Security::{
            AclSizeInformation, GetAce, GetAclInformation, GetLengthSid, ACCESS_ALLOWED_ACE,
            ACL_SIZE_INFORMATION,
        };
        let buf = token_information(token, TokenDefaultDacl).expect("default DACL");
        let dacl = unsafe { (*(buf.as_ptr() as *const TOKEN_DEFAULT_DACL)).DefaultDacl };
        let mut info = ACL_SIZE_INFORMATION::default();
        unsafe {
            GetAclInformation(
                dacl,
                std::ptr::from_mut(&mut info).cast(),
                std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                AclSizeInformation,
            )
        }
        .expect("ACL information");
        (0..info.AceCount)
            .map(|index| {
                let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
                unsafe { GetAce(dacl, index, &mut ace) }.expect("ACE");
                let allowed = ace as *const ACCESS_ALLOWED_ACE;
                let sid = PSID(unsafe { std::ptr::addr_of!((*allowed).SidStart) } as *mut _);
                let len = unsafe { GetLengthSid(sid) } as usize;
                let bytes = unsafe { std::slice::from_raw_parts(sid.0 as *const u8, len) }.to_vec();
                (bytes, unsafe { (*allowed).Mask })
            })
            .collect()
    }

    fn write_bits(mask: u32) -> u32 {
        use windows::Win32::Foundation::GENERIC_WRITE;
        let specific_write =
            0x0002 | 0x0004 | 0x0010 | 0x0100 | 0x0001_0000 | 0x0004_0000 | 0x0008_0000;
        mask & (GENERIC_WRITE.0 | GENERIC_ALL.0 | specific_write)
    }

    #[test]
    fn the_logon_sid_may_only_read_what_a_sandboxed_command_creates() {
        let source = open_self_token().expect("own token");
        let logon = logon_sid_bytes(&source).expect("logon SID");
        let token = create_restricted(Mode::Workspace, &[]).expect("token");
        let entries = default_dacl_entries(&token);
        let logon_entry = entries
            .iter()
            .find(|(sid, _)| *sid == logon)
            .expect("logon SID entry");
        assert_eq!(write_bits(logon_entry.1), 0, "{:#x}", logon_entry.1);
        assert_eq!(logon_entry.1, LOGON_SID_DEFAULT_ACCESS);
    }

    #[test]
    fn every_launch_gets_its_own_sid_with_full_access_to_its_own_objects() {
        let user = user_sid_bytes(&open_self_token().expect("own token")).expect("user SID");
        let system = well_known_sid(WinLocalSystemSid).expect("SYSTEM SID");
        let first = default_dacl_entries(&create_restricted(Mode::Strict, &[]).expect("first"));
        let second = default_dacl_entries(&create_restricted(Mode::Strict, &[]).expect("second"));
        let launch_of = |entries: &[(Vec<u8>, u32)]| {
            entries
                .iter()
                .find(|(sid, mask)| *mask == GENERIC_ALL.0 && *sid != user && *sid != system)
                .map(|(sid, _)| sid.clone())
                .expect("per-launch SID entry")
        };
        assert_ne!(launch_of(&first), launch_of(&second));
    }

    #[test]
    fn a_token_record_is_never_read_past_a_short_buffer() {
        let short = vec![0u8; std::mem::size_of::<TOKEN_USER>() - 1];
        assert!(read_token_record::<TOKEN_USER>(&short).is_err());
        let exact = vec![0u8; std::mem::size_of::<TOKEN_ELEVATION>()];
        assert_eq!(
            read_token_record::<TOKEN_ELEVATION>(&exact)
                .unwrap()
                .TokenIsElevated,
            0
        );
    }

    #[test]
    fn the_per_launch_sid_is_a_well_formed_domain_style_sid() {
        let sid = launch_sid_from([1, 2, 3, 4]);
        assert_eq!(sid.len(), 28);
        assert_eq!(&sid[..8], &[1u8, 5, 0, 0, 0, 0, 0, 5]);
        assert_eq!(&sid[8..12], &21u32.to_le_bytes());
        assert_eq!(&sid[24..28], &4u32.to_le_bytes());
    }

    #[test]
    fn tokens_for_both_modes_are_created_with_write_sids() {
        let sids = [WriteSid::for_path(Path::new(r"C:\ws")).unwrap()];
        for mode in [Mode::Workspace, Mode::Strict] {
            let token = create_restricted(mode, &sids).expect("token creation should succeed");
            assert!(!token.raw().is_invalid());
        }
    }
}
