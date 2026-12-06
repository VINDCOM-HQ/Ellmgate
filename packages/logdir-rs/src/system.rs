use std::ffi::{CStr, CString};
use std::fs::{File, Permissions};
use std::io::{self, Read};
use std::os::fd::AsFd;
use std::os::unix::fs::{MetadataExt, PermissionsExt, fchown};

use ellmgate_logdir_sys as sys;

use crate::decision::{
    Caller, Entry, LogRoot, MARKER_CONTENT, MARKER_NAME, Marker, Node, PRIVATE_MODE, check_marker,
    check_root_path,
};
use crate::outcome::Outcome;

#[cfg(target_os = "macos")]
const ROOT_COMPONENTS: [&CStr; 3] = [c"Library", c"Logs", c"Ellmgate"];
#[cfg(not(target_os = "macos"))]
const ROOT_COMPONENTS: [&CStr; 3] = [c"var", c"log", c"ellmgate"];

pub struct SystemRoot {
    folder: File,
}

pub fn open_log_root() -> Result<SystemRoot, Outcome> {
    let mut current = File::from(sys::open_filesystem_root().map_err(|_| Outcome::RootUnsafe)?);
    let mut nodes = vec![node_of(&current)?];
    for name in ROOT_COMPONENTS {
        let next = match sys::open_directory_at(current.as_fd(), name) {
            Ok(fd) => File::from(fd),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(Outcome::RootMissing);
            }
            Err(_) => return Err(Outcome::RootUnsafe),
        };
        nodes.push(node_of(&next)?);
        current = next;
    }
    check_root_path(&nodes)?;
    check_marker(read_marker(&current)?.as_ref())?;
    Ok(SystemRoot { folder: current })
}

fn read_marker(root: &File) -> Result<Option<Marker>, Outcome> {
    let name = c_name(MARKER_NAME).map_err(|_| Outcome::RootUnsafe)?;
    let file = match sys::open_file_at(root.as_fd(), &name) {
        Ok(fd) => File::from(fd),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Outcome::RootUnsafe),
    };
    let metadata = file.metadata().map_err(|_| Outcome::RootUnsafe)?;
    let regular = metadata.is_file();
    let mut content = Vec::new();
    if regular {
        let limit = u64::try_from(MARKER_CONTENT.len()).map_err(|_| Outcome::RootUnsafe)? + 1;
        file.take(limit)
            .read_to_end(&mut content)
            .map_err(|_| Outcome::RootUnsafe)?;
    }
    Ok(Some(Marker {
        owner: metadata.uid(),
        mode: metadata.mode(),
        regular,
        content,
    }))
}

fn node_of(folder: &File) -> Result<Node, Outcome> {
    let metadata = folder.metadata().map_err(|_| Outcome::RootUnsafe)?;
    if !metadata.is_dir() {
        return Err(Outcome::RootUnsafe);
    }
    Ok(Node {
        owner: metadata.uid(),
        mode: metadata.mode(),
    })
}

fn c_name(name: &str) -> io::Result<CString> {
    CString::new(name).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
}

impl SystemRoot {
    fn open_entry(&self, name: &str) -> io::Result<File> {
        sys::open_directory_at(self.folder.as_fd(), &c_name(name)?).map(File::from)
    }
}

impl LogRoot for SystemRoot {
    fn inspect(&self, name: &str) -> io::Result<Entry> {
        match self.open_entry(name) {
            Ok(entry) => {
                let metadata = entry.metadata()?;
                Ok(Entry::Directory {
                    owner: metadata.uid(),
                    mode: metadata.mode(),
                })
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Entry::Missing),
            Err(error) if sys::is_link_or_not_directory(&error) => Ok(Entry::Other),
            Err(error) => Err(error),
        }
    }

    fn create(&self, name: &str) -> io::Result<()> {
        sys::make_private_directory_at(self.folder.as_fd(), &c_name(name)?)
    }

    fn hand_over(&self, name: &str, caller: Caller) -> io::Result<()> {
        let entry = self.open_entry(name)?;
        let metadata = entry.metadata()?;
        if !metadata.is_dir() || metadata.uid() != 0 {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        entry.set_permissions(Permissions::from_mode(PRIVATE_MODE))?;
        fchown(&entry, Some(caller.uid), Some(caller.gid))
    }

    fn discard(&self, name: &str) -> io::Result<()> {
        sys::remove_directory_at(self.folder.as_fd(), &c_name(name)?)
    }
}
