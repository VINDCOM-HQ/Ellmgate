use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &std::fs::Metadata) -> bool {
    false
}

#[cfg(windows)]
fn remove_link(path: &Path) -> std::io::Result<()> {
    std::fs::remove_dir(path).or_else(|_| std::fs::remove_file(path))
}

#[cfg(not(windows))]
fn remove_link(path: &Path) -> std::io::Result<()> {
    std::fs::remove_file(path)
}

fn entry_label(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(super) fn remove_stale_entry(path: &Path) {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            tracing::warn!(entry = %entry_label(path), error = %error, "could not inspect a stale managed entry");
            return;
        }
    };
    let result = if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
        remove_link(path)
    } else if metadata.is_dir() {
        ellmgate_safe_remove::remove_dir_all_checked(path)
    } else {
        return;
    };
    if let Err(error) = result {
        tracing::warn!(entry = %entry_label(path), error = %error, "refused or failed to remove a stale managed entry");
    }
}

pub(super) fn prune_unmanaged_entries(dir: &Path, managed: &HashSet<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_link = entry
            .file_type()
            .is_ok_and(|file_type| file_type.is_symlink());
        let is_managed = !is_link
            && (managed.contains(&path)
                || std::fs::canonicalize(&path).is_ok_and(|resolved| managed.contains(&resolved)));
        if !is_managed {
            remove_stale_entry(&path);
        }
    }
}
