#[cfg(target_os = "macos")]
pub mod macos_acl;
mod protocol;
#[cfg(all(test, not(debug_assertions)))]
mod test_env_lock;
#[cfg(all(test, unix))]
mod test_executable;
mod trust;
#[cfg(unix)]
mod trusted_path;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub use protocol::{HELPER_NOT_FOUND_EXIT, HelperError};
pub use trust::{
    DiscoveryFailure, HELPER_SIGN_IDENTIFIER, RELEASE_TEAM_ID, TrustFailure, designated_requirement,
};

pub const HELPER_BINARY_NAME: &str = "ellmgate-keychain-helper";
pub const MACOS_PACKAGE_INSTALL_DIR: &str = "/Library/Application Support/ellmgate/bin";

#[cfg(debug_assertions)]
const ENV_HELPER_OVERRIDE: &str = "ELLMGATE_KEYCHAIN_HELPER";
const ROOT_UID: u32 = 0;
const RELEASE_BUILD_IS_MANAGED: bool = !cfg!(debug_assertions);

#[derive(Clone, Debug)]
pub struct HelperDiscovery {
    pub executable_dir: Option<PathBuf>,
    pub install_dir: Option<PathBuf>,
    pub env_override: Option<PathBuf>,
    pub managed: bool,
    pub current_uid: u32,
    pub trusted_owner_uid: u32,
}

#[cfg(debug_assertions)]
fn development_helper_override() -> Option<PathBuf> {
    env_nonempty(ENV_HELPER_OVERRIDE).map(PathBuf::from)
}

#[cfg(not(debug_assertions))]
fn development_helper_override() -> Option<PathBuf> {
    None
}

fn system_install_dir() -> Option<PathBuf> {
    cfg!(target_os = "macos").then(|| PathBuf::from(MACOS_PACKAGE_INSTALL_DIR))
}

fn executable_dir() -> Option<PathBuf> {
    let binary = ellmgate_process_self::image_path().ok()?;
    let binary = std::fs::canonicalize(&binary).unwrap_or(binary);
    binary.parent().map(Path::to_path_buf)
}

impl HelperDiscovery {
    pub fn from_process() -> Self {
        Self {
            executable_dir: executable_dir(),
            install_dir: system_install_dir(),
            env_override: development_helper_override(),
            managed: RELEASE_BUILD_IS_MANAGED,
            current_uid: current_uid(),
            trusted_owner_uid: ROOT_UID,
        }
    }

    pub fn is_managed(&self) -> bool {
        self.managed
    }

    pub fn env_override_allowed(&self) -> bool {
        !self.is_managed()
    }

    pub fn resolve(&self) -> Option<KeychainHelper> {
        self.try_resolve().ok()
    }

    pub fn try_resolve(&self) -> Result<KeychainHelper, DiscoveryFailure> {
        let mut rejected = None;
        for candidate in self.candidates() {
            match self.accept(&candidate) {
                Ok(()) => {
                    return Ok(KeychainHelper {
                        path: candidate,
                        discovery: self.clone(),
                    });
                }
                Err(TrustFailure::Unreadable) => {}
                Err(failure) => {
                    rejected.get_or_insert(failure);
                }
            }
        }
        Err(rejected.map_or(DiscoveryFailure::NotFound, DiscoveryFailure::Rejected))
    }

    fn candidates(&self) -> Vec<PathBuf> {
        if self.is_managed() {
            return self
                .install_dir
                .iter()
                .map(|directory| directory.join(HELPER_BINARY_NAME))
                .collect();
        }
        let mut candidates = Vec::new();
        for directory in [&self.executable_dir, &self.install_dir]
            .into_iter()
            .flatten()
        {
            let candidate = directory.join(HELPER_BINARY_NAME);
            if !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
        if self.env_override_allowed()
            && let Some(override_path) = &self.env_override
        {
            candidates.push(override_path.clone());
        }
        candidates
    }

    fn accept(&self, candidate: &Path) -> Result<(), TrustFailure> {
        if !self.is_managed() {
            return trust::check_file_trust(candidate, self.current_uid);
        }
        let identity = managed_identity(candidate, self.trusted_owner_uid)?;
        verify_code_signature_once(candidate, identity)
    }
}

#[cfg(unix)]
fn managed_identity(
    candidate: &Path,
    trusted_owner_uid: u32,
) -> Result<FileIdentity, TrustFailure> {
    trusted_path::verify_executable(candidate, trusted_owner_uid)
}

#[cfg(not(unix))]
fn managed_identity(
    candidate: &Path,
    _trusted_owner_uid: u32,
) -> Result<FileIdentity, TrustFailure> {
    trust::check_file_trust(candidate, ROOT_UID)?;
    file_identity(candidate)
}

#[derive(Clone, Debug)]
pub struct KeychainHelper {
    path: PathBuf,
    discovery: HelperDiscovery,
}

impl KeychainHelper {
    pub fn discover() -> Option<Self> {
        HelperDiscovery::from_process().resolve()
    }

    pub fn try_discover() -> Result<Self, DiscoveryFailure> {
        HelperDiscovery::from_process().try_resolve()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn recheck(&self) -> Result<(), HelperError> {
        self.discovery
            .accept(&self.path)
            .map_err(HelperError::Untrusted)
    }

    pub fn load(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, HelperError> {
        self.recheck()?;
        let run = protocol::run(&self.path, &["load", service, account], None)
            .map_err(HelperError::Spawn)?;
        match run.code {
            0 => Ok(Some(run.stdout)),
            HELPER_NOT_FOUND_EXIT => Ok(None),
            code => Err(HelperError::Rejected {
                command: "load",
                code,
            }),
        }
    }

    pub fn store(&self, service: &str, account: &str, secret: &[u8]) -> Result<(), HelperError> {
        self.recheck()?;
        let run = protocol::run(&self.path, &["store", service, account], Some(secret))
            .map_err(HelperError::Spawn)?;
        match run.code {
            0 => Ok(()),
            code => Err(HelperError::Rejected {
                command: "store",
                code,
            }),
        }
    }

    pub fn delete(&self, service: &str, account: &str) -> Result<(), HelperError> {
        self.recheck()?;
        let run = protocol::run(&self.path, &["delete", service, account], None)
            .map_err(HelperError::Spawn)?;
        match run.code {
            0 | HELPER_NOT_FOUND_EXIT => Ok(()),
            code => Err(HelperError::Rejected {
                command: "delete",
                code,
            }),
        }
    }
}

#[cfg(debug_assertions)]
fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|value| !value.is_empty())
}

#[cfg(unix)]
fn current_uid() -> u32 {
    unsafe { libc::getuid() }
}

#[cfg(not(unix))]
fn current_uid() -> u32 {
    0
}

const REJECTED_SIGNATURE_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FileIdentity {
    device: u64,
    inode: u64,
    len: u64,
    modified: u128,
    changed: i64,
    changed_nanos: i64,
}

#[derive(Clone, Copy, Debug)]
enum SignatureVerdict {
    Accepted,
    Rejected(TrustFailure, Instant),
}

#[derive(Debug, Default)]
struct SignatureVerdicts {
    entries: HashMap<PathBuf, (FileIdentity, SignatureVerdict)>,
}

impl SignatureVerdicts {
    fn cached(
        &self,
        candidate: &Path,
        identity: FileIdentity,
        now: Instant,
    ) -> Option<Result<(), TrustFailure>> {
        let (seen, verdict) = self.entries.get(candidate)?;
        if *seen != identity {
            return None;
        }
        match verdict {
            SignatureVerdict::Accepted => Some(Ok(())),
            SignatureVerdict::Rejected(failure, at)
                if now.saturating_duration_since(*at) < REJECTED_SIGNATURE_TTL =>
            {
                Some(Err(*failure))
            }
            SignatureVerdict::Rejected(..) => None,
        }
    }

    fn record(
        &mut self,
        candidate: &Path,
        identity: FileIdentity,
        outcome: Result<(), TrustFailure>,
        now: Instant,
    ) {
        let verdict = match outcome {
            Ok(()) => SignatureVerdict::Accepted,
            Err(failure) => SignatureVerdict::Rejected(failure, now),
        };
        self.entries
            .insert(candidate.to_path_buf(), (identity, verdict));
    }
}

fn signature_verdicts() -> &'static Mutex<SignatureVerdicts> {
    static VERDICTS: OnceLock<Mutex<SignatureVerdicts>> = OnceLock::new();
    VERDICTS.get_or_init(|| Mutex::new(SignatureVerdicts::default()))
}

fn verify_code_signature_once(
    candidate: &Path,
    identity: FileIdentity,
) -> Result<(), TrustFailure> {
    verify_signature_with(
        signature_verdicts(),
        candidate,
        identity,
        Instant::now(),
        trust::check_code_signature,
    )
}

fn verify_signature_with(
    verdicts: &Mutex<SignatureVerdicts>,
    candidate: &Path,
    identity: FileIdentity,
    now: Instant,
    check: impl Fn(&Path) -> Result<(), TrustFailure>,
) -> Result<(), TrustFailure> {
    if let Ok(verdicts) = verdicts.lock()
        && let Some(outcome) = verdicts.cached(candidate, identity, now)
    {
        return outcome;
    }
    let outcome = check(candidate);
    if let Ok(mut verdicts) = verdicts.lock() {
        verdicts.record(candidate, identity, outcome, now);
    }
    outcome
}

#[cfg(any(test, not(unix)))]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct InodeStamp {
    device: u64,
    inode: u64,
    changed: i64,
    changed_nanos: i64,
}

#[cfg(all(test, unix))]
fn inode_stamp(metadata: &std::fs::Metadata) -> InodeStamp {
    use std::os::unix::fs::MetadataExt;
    InodeStamp {
        device: metadata.dev(),
        inode: metadata.ino(),
        changed: metadata.ctime(),
        changed_nanos: metadata.ctime_nsec(),
    }
}

#[cfg(not(unix))]
fn inode_stamp(_metadata: &std::fs::Metadata) -> InodeStamp {
    InodeStamp::default()
}

#[cfg(any(test, not(unix)))]
fn file_identity(candidate: &Path) -> Result<FileIdentity, TrustFailure> {
    let metadata = std::fs::metadata(candidate).map_err(|_| TrustFailure::Unreadable)?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| since.as_nanos())
        .unwrap_or_default();
    let stamp = inode_stamp(&metadata);
    Ok(FileIdentity {
        device: stamp.device,
        inode: stamp.inode,
        len: metadata.len(),
        modified,
        changed: stamp.changed,
        changed_nanos: stamp.changed_nanos,
    })
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
