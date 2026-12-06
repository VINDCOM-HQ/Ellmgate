use std::os::fd::{AsRawFd, OwnedFd};

use anyhow::{Context, Result, bail};

pub(super) fn reject_writable_entries(fd: &OwnedFd) -> Result<()> {
    if ellmgate_keychain_helper_client::macos_acl::has_writable_entries(fd.as_raw_fd())
        .context("could not read machine-scope access control entries")?
    {
        bail!("a machine-scope path is writable through an access control entry");
    }
    Ok(())
}
