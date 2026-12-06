#![allow(clippy::unwrap_used)]

use std::path::Path;

use ellmgate_engine_store::fs_probe::{
    CIFS_SUPER_MAGIC, FUSE_SUPER_MAGIC, NFS_SUPER_MAGIC, SMB_SUPER_MAGIC, SMB2_SUPER_MAGIC,
    classify_canonical_volume, classify_linux_magic, classify_type_name, fstypename_to_string,
    mount_type_for, nearest_existing, refuse_network,
};
use ellmgate_engine_store::{FilesystemKind, StoreError, probe_filesystem};

const MOUNTINFO: &str = "\
22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw
40 22 0:40 / /home/dev/remote rw,nosuid shared:20 - fuse.sshfs dev@host:/srv rw,user_id=1000
41 22 0:41 / /mnt/my\\040share rw shared:21 - cifs //server/share rw
42 22 0:42 / /home/dev/local-fuse rw shared:22 - fuse.gocryptfs /enc rw
";

#[test]
fn linux_network_magics_are_refused_and_local_ones_allowed() {
    for magic in [
        NFS_SUPER_MAGIC,
        SMB_SUPER_MAGIC,
        SMB2_SUPER_MAGIC,
        CIFS_SUPER_MAGIC,
    ] {
        assert!(matches!(
            classify_linux_magic(magic, None),
            FilesystemKind::Network(_)
        ));
    }
    assert_eq!(classify_linux_magic(0xEF53, None), FilesystemKind::Local);
    assert_eq!(
        classify_linux_magic(FUSE_SUPER_MAGIC, Some("fuse.sshfs")),
        FilesystemKind::Network("fuse.sshfs".to_owned())
    );
    assert_eq!(
        classify_linux_magic(FUSE_SUPER_MAGIC, Some("fuse.gocryptfs")),
        FilesystemKind::Local
    );
}

#[test]
fn bsd_type_names_are_classified() {
    for name in ["nfs", "smbfs", "afpfs", "webdav", "NFS"] {
        assert!(
            matches!(classify_type_name(name), FilesystemKind::Network(_)),
            "{name}"
        );
    }
    for name in ["apfs", "hfs", "ext4"] {
        assert_eq!(classify_type_name(name), FilesystemKind::Local);
    }
}

#[test]
fn mountinfo_picks_the_longest_matching_mount_point() {
    assert_eq!(
        mount_type_for(MOUNTINFO, Path::new("/home/dev/remote/project/.data")).as_deref(),
        Some("fuse.sshfs")
    );
    assert_eq!(
        mount_type_for(MOUNTINFO, Path::new("/mnt/my share/x")).as_deref(),
        Some("cifs")
    );
    assert_eq!(
        mount_type_for(MOUNTINFO, Path::new("/home/dev/remote-not")).as_deref(),
        Some("ext4")
    );
    assert_eq!(mount_type_for("garbage line", Path::new("/x")), None);
}

#[test]
fn refusal_names_the_filesystem() {
    assert!(refuse_network(FilesystemKind::Local).is_ok());
    assert_eq!(
        refuse_network(FilesystemKind::Network("smb".to_owned())).unwrap_err(),
        StoreError::UnsupportedFilesystem {
            filesystem: "smb".to_owned()
        }
    );
}

#[test]
fn the_local_temp_directory_is_local_even_before_the_root_exists() {
    let missing = std::env::temp_dir()
        .join("ellmgate-store-probe-missing")
        .join("a")
        .join("b");
    assert_eq!(nearest_existing(&missing), std::env::temp_dir());
    assert_eq!(probe_filesystem(&missing).unwrap(), FilesystemKind::Local);
}

#[cfg(target_os = "windows")]
#[test]
fn unc_paths_are_treated_as_network() {
    assert!(matches!(
        probe_filesystem(Path::new(r"\\server\share\ellmgate")).unwrap(),
        FilesystemKind::Network(_)
    ));
    assert!(matches!(
        probe_filesystem(Path::new(r"\\?\UNC\server\share\ellmgate")).unwrap(),
        FilesystemKind::Network(_)
    ));
}

#[test]
fn canonical_unc_volumes_are_network_and_drive_letters_are_local() {
    assert_eq!(
        classify_canonical_volume(Path::new(r"\\?\UNC\server\share\ellmgate")),
        FilesystemKind::Network("remote drive".to_owned())
    );
    assert_eq!(
        classify_canonical_volume(Path::new(r"\\?\C:\Users\dev\ellmgate")),
        FilesystemKind::Local
    );
    assert_eq!(
        classify_canonical_volume(Path::new(r"\\?\Volume{0}\ellmgate")),
        FilesystemKind::Local
    );
}

#[test]
fn a_network_canonical_volume_is_refused_with_its_name() {
    assert_eq!(
        refuse_network(classify_canonical_volume(Path::new(r"\\?\UNC\nas\home"))).unwrap_err(),
        StoreError::UnsupportedFilesystem {
            filesystem: "remote drive".to_owned()
        }
    );
}

fn raw_name(text: &[u8]) -> Vec<std::ffi::c_char> {
    text.iter()
        .map(|byte| std::ffi::c_char::from_ne_bytes(byte.to_ne_bytes()))
        .collect()
}

#[test]
fn fstypename_is_read_up_to_the_first_nul_and_never_past_the_array() {
    assert_eq!(fstypename_to_string(&raw_name(b"smbfs\0junk")), "smbfs");
    assert_eq!(fstypename_to_string(&raw_name(b"nfs")), "nfs");
    assert_eq!(fstypename_to_string(&raw_name(b"\0")), "");
    assert_eq!(fstypename_to_string(&raw_name(&[b'a'; 16])), "a".repeat(16));
    assert!(matches!(
        classify_type_name(&fstypename_to_string(&raw_name(b"webdav\0\0\0"))),
        FilesystemKind::Network(_)
    ));
}

#[cfg(target_os = "windows")]
#[test]
fn a_local_drive_path_is_probed_as_local() {
    let scratch = std::env::temp_dir();
    assert_eq!(probe_filesystem(&scratch).unwrap(), FilesystemKind::Local);
    assert_eq!(
        classify_canonical_volume(&std::fs::canonicalize(&scratch).unwrap()),
        FilesystemKind::Local
    );
}
