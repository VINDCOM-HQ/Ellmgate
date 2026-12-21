use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};

use super::{denied, reparse_tag_is_data_only};

const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FILE_SHARE_READ: u32 = 0x1;
const FILE_SHARE_WRITE: u32 = 0x2;
const FILE_SHARE_DELETE: u32 = 0x4;
const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const DELETE: u32 = 0x0001_0000;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const FILE_RENAME_INFO_CLASS: i32 = 3;
const FILE_DISPOSITION_INFO_CLASS: i32 = 4;
const FILE_ATTRIBUTE_TAG_INFO_CLASS: i32 = 9;

#[repr(C)]
#[derive(Default)]
struct ByHandleFileInformation {
    attributes: u32,
    creation_time: [u32; 2],
    last_access_time: [u32; 2],
    last_write_time: [u32; 2],
    volume_serial_number: u32,
    size_high: u32,
    size_low: u32,
    number_of_links: u32,
    index_high: u32,
    index_low: u32,
}

#[repr(C)]
#[derive(Default)]
struct FileAttributeTagInfo {
    attributes: u32,
    reparse_tag: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFinalPathNameByHandleW(file: *mut c_void, path: *mut u16, length: u32, flags: u32)
    -> u32;
    fn GetFileInformationByHandle(file: *mut c_void, info: *mut ByHandleFileInformation) -> i32;
    fn GetFileInformationByHandleEx(
        file: *mut c_void,
        class: i32,
        info: *mut c_void,
        size: u32,
    ) -> i32;
    fn SetFileInformationByHandle(
        file: *mut c_void,
        class: i32,
        info: *const c_void,
        size: u32,
    ) -> i32;
}

fn handle(file: &File) -> *mut c_void {
    file.as_raw_handle()
}

fn final_path(file: &File) -> std::io::Result<PathBuf> {
    let mut buffer = vec![0u16; 1024];
    loop {
        let written = unsafe {
            GetFinalPathNameByHandleW(handle(file), buffer.as_mut_ptr(), buffer.len() as u32, 0)
        } as usize;
        if written == 0 {
            return Err(std::io::Error::last_os_error());
        }
        if written < buffer.len() {
            let text = String::from_utf16_lossy(&buffer[..written]);
            return Ok(dunce::simplified(Path::new(&text)).to_path_buf());
        }
        buffer.resize(written + 1, 0);
    }
}

fn comparable(path: &Path) -> String {
    dunce::simplified(path)
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase()
}

fn same_path(left: &Path, right: &Path) -> bool {
    comparable(left) == comparable(right)
}

fn file_information(file: &File) -> std::io::Result<ByHandleFileInformation> {
    let mut info = ByHandleFileInformation::default();
    if unsafe { GetFileInformationByHandle(handle(file), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(info)
}

fn reparse_tag(file: &File) -> std::io::Result<u32> {
    let mut info = FileAttributeTagInfo::default();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle(file),
            FILE_ATTRIBUTE_TAG_INFO_CLASS,
            (&mut info as *mut FileAttributeTagInfo).cast(),
            std::mem::size_of::<FileAttributeTagInfo>() as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(info.reparse_tag)
}

enum Expect {
    File,
    Directory,
}

fn open_verified(
    path: &Path,
    access: u32,
    share: u32,
    expect: Expect,
    extra: &mut OpenOptions,
) -> std::io::Result<File> {
    let flags = match expect {
        Expect::Directory => FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
        Expect::File => FILE_FLAG_OPEN_REPARSE_POINT,
    };
    let file = extra
        .access_mode(access)
        .share_mode(share)
        .custom_flags(flags)
        .open(path)?;
    verify(&file, path, expect)?;
    Ok(file)
}

fn verify(file: &File, path: &Path, expect: Expect) -> std::io::Result<ByHandleFileInformation> {
    if !same_path(&final_path(file)?, path) {
        return Err(denied(
            "the path resolved somewhere else when it was opened",
        ));
    }
    let info = file_information(file)?;
    if info.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        && !reparse_tag_is_data_only(reparse_tag(file)?)
    {
        return Err(denied("the path is a link or mount point"));
    }
    let is_directory = info.attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    match expect {
        Expect::Directory if !is_directory => Err(denied("the path is not a directory")),
        Expect::File if is_directory => Err(denied("the path is not a regular file")),
        _ => Ok(info),
    }
}

fn share_all() -> u32 {
    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
}

pub fn file_identity(path: &Path) -> std::io::Result<(u64, u64)> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(share_all())
        .open(path)?;
    let info = file_information(&file)?;
    let index = (u64::from(info.index_high) << 32) | u64::from(info.index_low);
    Ok((u64::from(info.volume_serial_number), index))
}

pub fn read(path: &Path, bound: Option<u64>) -> std::io::Result<Vec<u8>> {
    let mut options = OpenOptions::new();
    options.read(true);
    let probe = open_verified(path, GENERIC_READ, share_all(), Expect::File, &mut options)?;
    let identity = file_information(&probe)?;
    let mut file = if identity.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        let hydrated = OpenOptions::new().read(true).open(path)?;
        let reopened = file_information(&hydrated)?;
        let same_file = reopened.volume_serial_number == identity.volume_serial_number
            && reopened.index_high == identity.index_high
            && reopened.index_low == identity.index_low;
        if !same_file || !same_path(&final_path(&hydrated)?, path) {
            return Err(denied("the file changed while it was being opened"));
        }
        hydrated
    } else {
        probe
    };
    let mut contents = Vec::new();
    if let Some(limit) = bound {
        if file_information(&file)?.number_of_links > 1 {
            return Err(denied("the file has other hard links"));
        }
        file.take(limit.saturating_add(1))
            .read_to_end(&mut contents)?;
    } else {
        file.read_to_end(&mut contents)?;
    }
    Ok(contents)
}

fn delete_by_handle(file: &File) -> std::io::Result<()> {
    let delete: u8 = 1;
    let ok = unsafe {
        SetFileInformationByHandle(
            handle(file),
            FILE_DISPOSITION_INFO_CLASS,
            (&delete as *const u8).cast(),
            1,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn rename_into(file: &File, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = target.as_os_str().encode_wide().collect();
    let header = 20usize;
    let bytes = header + wide.len() * 2 + 2;
    let mut buffer = vec![0u64; bytes.div_ceil(8)];
    let base = buffer.as_mut_ptr().cast::<u8>();
    unsafe {
        base.cast::<u32>().write(1);
        base.add(8)
            .cast::<*mut c_void>()
            .write(std::ptr::null_mut());
        base.add(16).cast::<u32>().write((wide.len() * 2) as u32);
        std::ptr::copy_nonoverlapping(wide.as_ptr(), base.add(20).cast::<u16>(), wide.len());
    }
    let ok = unsafe {
        SetFileInformationByHandle(
            handle(file),
            FILE_RENAME_INFO_CLASS,
            base.cast(),
            (buffer.len() * 8) as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn split(path: &Path) -> std::io::Result<(&Path, &std::ffi::OsStr)> {
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => Ok((parent, name)),
        _ => Err(denied("the path has no parent directory")),
    }
}

pub(super) fn open_parent(parent: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    open_verified(
        parent,
        FILE_READ_ATTRIBUTES | GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        Expect::Directory,
        &mut options,
    )
}

pub fn write_atomic(path: &Path, contents: &[u8], temp_name: &str) -> std::io::Result<()> {
    let (parent, _) = split(path)?;
    let _directory = open_parent(parent)?;
    if std::fs::symlink_metadata(path).is_ok() {
        let mut options = OpenOptions::new();
        options.read(true);
        let existing = open_verified(
            path,
            FILE_READ_ATTRIBUTES,
            share_all(),
            Expect::File,
            &mut options,
        )?;
        if file_information(&existing)?.number_of_links > 1 {
            return Err(denied(
                "the file has other hard links, so writing it could change a file elsewhere",
            ));
        }
    }
    let temp_path = parent.join(temp_name);
    let mut temp = OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(GENERIC_WRITE | DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&temp_path)?;
    let outcome = verify(&temp, &temp_path, Expect::File)
        .and_then(|_| temp.write_all(contents))
        .and_then(|()| temp.flush())
        .and_then(|()| rename_into(&temp, path))
        .and_then(|()| {
            if same_path(&final_path(&temp)?, path) {
                Ok(())
            } else {
                Err(denied("the file landed somewhere else"))
            }
        });
    if outcome.is_err() {
        let _ = delete_by_handle(&temp);
    }
    outcome
}

pub fn create_dir(path: &Path) -> std::io::Result<()> {
    match std::fs::create_dir(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let mut options = OpenOptions::new();
    options.read(true);
    open_verified(
        path,
        FILE_READ_ATTRIBUTES,
        share_all(),
        Expect::Directory,
        &mut options,
    )
    .map(|_| ())
}

pub fn remove(path: &Path) -> std::io::Result<()> {
    let mut options = OpenOptions::new();
    let file = open_verified(
        path,
        DELETE | FILE_READ_ATTRIBUTES,
        share_all(),
        Expect::File,
        &mut options,
    )?;
    delete_by_handle(&file)
}
