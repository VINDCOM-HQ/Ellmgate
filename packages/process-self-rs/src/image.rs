use std::io;
use std::path::{Path, PathBuf};

pub fn image_path() -> io::Result<PathBuf> {
    validated(kernel::image_path()?)
}

fn validated(path: PathBuf) -> io::Result<PathBuf> {
    if !path.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the process image path is not absolute",
        ));
    }
    if !is_regular_file(&path) {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "the process image path is not a regular file",
        ));
    }
    Ok(path)
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_file())
        .unwrap_or(false)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
mod kernel {
    use std::io;
    use std::path::PathBuf;

    pub(super) fn image_path() -> io::Result<PathBuf> {
        std::fs::read_link("/proc/self/exe")
    }
}

#[cfg(target_os = "macos")]
mod kernel {
    use std::ffi::OsString;
    use std::io;
    use std::os::unix::ffi::OsStringExt;
    use std::path::PathBuf;

    const BUFFER_BYTES: usize = libc::PROC_PIDPATHINFO_MAXSIZE as usize;

    pub(super) fn image_path() -> io::Result<PathBuf> {
        let pid = libc::pid_t::try_from(std::process::id())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "process id out of range"))?;
        let mut buffer = vec![0u8; BUFFER_BYTES];
        let capacity = u32::try_from(buffer.len())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "buffer out of range"))?;
        let written = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), capacity) };
        let length = usize::try_from(written).map_err(|_| io::Error::last_os_error())?;
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        buffer.truncate(length);
        Ok(PathBuf::from(OsString::from_vec(buffer)))
    }
}

#[cfg(windows)]
mod kernel {
    use std::ffi::OsString;
    use std::io;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, PROCESS_NAME_WIN32, QueryFullProcessImageNameW,
    };

    const BUFFER_UNITS: usize = 32_768;

    pub(super) fn image_path() -> io::Result<PathBuf> {
        let mut buffer = vec![0u16; BUFFER_UNITS];
        let mut length = u32::try_from(buffer.len())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "buffer out of range"))?;
        let succeeded = unsafe {
            QueryFullProcessImageNameW(
                GetCurrentProcess(),
                PROCESS_NAME_WIN32,
                buffer.as_mut_ptr(),
                &mut length,
            )
        };
        if succeeded == 0 {
            return Err(io::Error::last_os_error());
        }
        let units = usize::try_from(length)
            .ok()
            .and_then(|length| buffer.get(..length))
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the process image path is longer than its buffer",
                )
            })?;
        Ok(PathBuf::from(OsString::from_wide(units)))
    }
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    windows
)))]
mod kernel {
    use std::io;
    use std::path::PathBuf;

    pub(super) fn image_path() -> io::Result<PathBuf> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "the process image path is not available on this platform",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_image_path_is_the_absolute_test_binary() {
        let path = image_path().expect("image path");
        assert!(path.is_absolute());
        assert!(path.is_file());
        let name = path
            .file_stem()
            .and_then(|name| name.to_str())
            .expect("image file name");
        assert!(name.starts_with("ellmgate_process_self"), "{name}");
    }

    #[test]
    fn the_image_path_is_stable_across_calls() {
        assert_eq!(image_path().expect("first"), image_path().expect("second"));
    }

    #[test]
    fn a_relative_image_path_is_refused() {
        let error = validated(PathBuf::from("ellmgate-engine")).expect_err("relative");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn a_missing_image_path_is_refused() {
        let missing = std::env::temp_dir().join("ellmgate-process-self-no-such-image");
        let error = validated(missing).expect_err("missing");
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn a_folder_is_not_accepted_as_the_image() {
        let folder = image_path()
            .expect("image path")
            .parent()
            .map(Path::to_path_buf)
            .expect("image folder");
        assert!(validated(folder).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_is_not_accepted_as_the_image() {
        let image = image_path().expect("image path");
        let link =
            std::env::temp_dir().join(format!("ellmgate-process-self-link-{}", std::process::id()));
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&image, &link).expect("symlink");
        let refused = validated(link.clone()).is_err();
        let _ = std::fs::remove_file(&link);
        assert!(refused);
    }
}
