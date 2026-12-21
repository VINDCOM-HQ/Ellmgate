use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
    OPEN_EXISTING,
};

use super::Identity;

#[derive(Default)]
struct Answers {
    opened: bool,
    id_read: bool,
    index_read: bool,
    id: FILE_ID_INFO,
    index: BY_HANDLE_FILE_INFORMATION,
}

fn ask(wide: &[u16]) -> Answers {
    let mut answers = Answers::default();
    let share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    let flags = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT;
    let id_size = u32::try_from(std::mem::size_of::<FILE_ID_INFO>()).unwrap_or(0);
    let id_out = std::ptr::from_mut(&mut answers.id).cast();
    let index_out = std::ptr::from_mut(&mut answers.index);
    let (opened, id_read, index_read) = unsafe {
        let handle = CreateFileW(
            wide.as_ptr(),
            0,
            share,
            std::ptr::null(),
            OPEN_EXISTING,
            flags,
            std::ptr::null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            (false, 0, 0)
        } else {
            let id_read = GetFileInformationByHandleEx(handle, FileIdInfo, id_out, id_size);
            let index_read = GetFileInformationByHandle(handle, index_out);
            CloseHandle(handle);
            (true, id_read, index_read)
        }
    };
    answers.opened = opened;
    answers.id_read = id_read != 0;
    answers.index_read = index_read != 0;
    answers
}

pub(super) fn of(path: &Path) -> Option<Identity> {
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let answers = ask(&wide);
    if !answers.opened || !answers.index_read {
        return None;
    }
    let index = answers.index;
    let links = u64::from(index.nNumberOfLinks);
    if answers.id_read {
        let bytes = answers.id.FileId.Identifier;
        let mut high = [0u8; 8];
        let mut low = [0u8; 8];
        high.copy_from_slice(&bytes[8..]);
        low.copy_from_slice(&bytes[..8]);
        return Some(Identity {
            volume: answers.id.VolumeSerialNumber,
            high: u64::from_le_bytes(high),
            low: u64::from_le_bytes(low),
            links,
        });
    }
    Some(Identity {
        volume: u64::from(index.dwVolumeSerialNumber),
        high: 0,
        low: (u64::from(index.nFileIndexHigh) << 32) | u64::from(index.nFileIndexLow),
        links,
    })
}

#[cfg(test)]
mod tests {
    use super::of;

    #[test]
    fn two_names_of_one_file_share_an_identity_and_a_copy_does_not() {
        let folder = std::env::temp_dir().join(format!("ph-identity-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap_or_else(|error| panic!("{error}"));
        let original = folder.join("original");
        let alias = folder.join("alias");
        let copy = folder.join("copy");
        std::fs::write(&original, "x").unwrap_or_else(|error| panic!("{error}"));
        std::fs::hard_link(&original, &alias).unwrap_or_else(|error| panic!("{error}"));
        std::fs::copy(&original, &copy).unwrap_or_else(|error| panic!("{error}"));
        let (first, second, third) = (of(&original), of(&alias), of(&copy));
        std::fs::remove_dir_all(&folder).unwrap_or_else(|error| panic!("{error}"));
        let first = first.unwrap_or_else(|| panic!("the original is identified"));
        assert_eq!(Some(first.key()), second.map(|found| found.key()));
        assert_eq!(first.links, 2);
        assert_ne!(Some(first.key()), third.map(|found| found.key()));
    }
}
