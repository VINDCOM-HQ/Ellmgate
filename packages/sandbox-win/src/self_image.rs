use anyhow::{bail, Context, Result};
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use windows::core::PWSTR;
use windows::Win32::System::Threading::{
    GetCurrentProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
};

const MAX_IMAGE_PATH_UNITS: usize = 32_768;

fn kernel_image_path() -> Result<PathBuf> {
    let mut buffer = vec![0u16; MAX_IMAGE_PATH_UNITS];
    let mut length = MAX_IMAGE_PATH_UNITS as u32;
    unsafe {
        QueryFullProcessImageNameW(
            GetCurrentProcess(),
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    }
    .context("reading the sandbox helper's image path")?;
    let units = buffer
        .get(..length as usize)
        .context("the sandbox helper's image path is longer than its buffer")?;
    Ok(PathBuf::from(std::ffi::OsString::from_wide(units)))
}

fn validated(path: PathBuf) -> Result<PathBuf> {
    if !path.is_absolute() {
        bail!("the sandbox helper's image path is not absolute");
    }
    if !is_regular_file(&path) {
        bail!("the sandbox helper's image path is not a regular file");
    }
    Ok(path)
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_file())
        .unwrap_or(false)
}

pub fn helper_path() -> Result<PathBuf> {
    validated(kernel_image_path()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_helper_path_is_the_absolute_image_of_this_process() {
        let path = helper_path().expect("image path");
        assert!(path.is_absolute());
        assert!(path.is_file());
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .expect("image file name");
        assert!(name.starts_with("ellmgate_sandbox"), "{name}");
        assert!(name.ends_with(".exe"), "{name}");
    }

    #[test]
    fn a_relative_or_missing_image_path_is_refused() {
        assert!(validated(PathBuf::from("ellmgate-sandbox.exe")).is_err());
        assert!(validated(PathBuf::from(r"C:\no-such-folder\ellmgate-sandbox.exe")).is_err());
    }

    #[test]
    fn a_folder_is_not_accepted_as_the_image() {
        let folder = std::env::current_dir().expect("current folder");
        assert!(validated(folder).is_err());
    }
}
