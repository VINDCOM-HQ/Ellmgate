use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::os::fd::{AsRawFd, OwnedFd};

use anyhow::{Context, Result, anyhow, bail};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

use crate::KeySource;

const KEY_LEN: usize = 32;
pub(crate) const SCRATCH_LEN: usize = KEY_LEN + 1;
pub(crate) const DERIVE_LABEL: &[u8] = b"ellmgate-provided-key-v1";
const MALFORMED: &str = "the supervisor-provided storage key must be exactly 32 non-zero bytes";

pub struct ProvidedKey {
    root: Zeroizing<[u8; KEY_LEN]>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Channel {
    Stream,
    Memfd,
}

impl ProvidedKey {
    pub fn from_fd(fd: OwnedFd) -> Result<Self> {
        let channel = channel_of(&fd)?;
        let mut file = File::from(fd);
        if channel == Channel::Memfd {
            file.seek(SeekFrom::Start(0))
                .context("could not rewind the supervisor-provided storage key")?;
        }
        let mut scratch = Zeroizing::new([0u8; SCRATCH_LEN]);
        let root = read_key_into(&mut file, &mut scratch);
        drop(file);
        Ok(Self { root: root? })
    }

    fn derive(&self, account: &str) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        if account.len() != 64 || !account.chars().all(|value| value.is_ascii_hexdigit()) {
            bail!("that is not an Ellmgate local storage key account")
        }
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(self.root.as_slice())
            .map_err(|_| anyhow!("invalid supervisor-provided storage key"))?;
        mac.update(DERIVE_LABEL);
        mac.update(b"\0");
        mac.update(account.as_bytes());
        mac.update(&[1]);
        let mut output = mac.finalize().into_bytes();
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        key.copy_from_slice(&output);
        output.as_mut_slice().zeroize();
        Ok(key)
    }
}

impl KeySource for ProvidedKey {
    fn load_or_create(&self, account: &str, _: bool) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        self.derive(account)
    }

    fn forget(&self, _: &str) -> Result<()> {
        bail!("a worker cannot forget its supervisor-provided storage key")
    }
}

fn channel_of(fd: &OwnedFd) -> Result<Channel> {
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not inspect the supervisor-provided storage key descriptor");
    }
    let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) };
    if flags < 0 {
        return Err(std::io::Error::last_os_error())
            .context("could not inspect the supervisor-provided storage key descriptor");
    }
    let access = flags & libc::O_ACCMODE;
    if access != libc::O_RDONLY && access != libc::O_RDWR {
        bail!("the supervisor-provided storage key descriptor is not readable")
    }
    match stat.st_mode & libc::S_IFMT {
        libc::S_IFIFO | libc::S_IFSOCK => Ok(Channel::Stream),
        libc::S_IFREG if is_memfd(fd, &stat) => Ok(Channel::Memfd),
        _ => bail!(
            "the supervisor-provided storage key must arrive over a pipe, a socket or a memfd"
        ),
    }
}

#[cfg(target_os = "linux")]
fn is_memfd(fd: &OwnedFd, stat: &libc::stat) -> bool {
    stat.st_nlink == 0 && unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GET_SEALS) } >= 0
}

#[cfg(not(target_os = "linux"))]
fn is_memfd(_: &OwnedFd, _: &libc::stat) -> bool {
    false
}

fn fill(reader: &mut impl Read, scratch: &mut [u8; SCRATCH_LEN]) -> Result<usize> {
    let mut filled = 0;
    while filled < scratch.len() {
        match reader.read(&mut scratch[filled..]) {
            Ok(0) => break,
            Ok(read) => filled += read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => {
                return Err(error).context("could not read the supervisor-provided storage key");
            }
        }
    }
    Ok(filled)
}

pub(crate) fn read_key_into(
    reader: &mut impl Read,
    scratch: &mut [u8; SCRATCH_LEN],
) -> Result<Zeroizing<[u8; KEY_LEN]>> {
    let filled = fill(reader, scratch);
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    let accepted = matches!(filled, Ok(KEY_LEN));
    if accepted {
        key.copy_from_slice(&scratch[..KEY_LEN]);
    }
    scratch.zeroize();
    filled?;
    if !accepted || *key == [0u8; KEY_LEN] {
        bail!(MALFORMED)
    }
    Ok(key)
}

#[cfg(test)]
#[path = "provided_key_tests.rs"]
mod tests;
