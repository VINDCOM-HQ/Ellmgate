use crate::write_grant::ensure_read_access;
use anyhow::{Context, Result};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

const MAX_DEPTH: usize = 3;
const MAX_ENTRIES: usize = 256;

fn plain_entry(path: &Path) -> Option<bool> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    let reparse = metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
    (!reparse).then(|| metadata.is_dir())
}

fn children(folder: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(folder)
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok().map(|found| found.path()))
                .collect()
        })
        .unwrap_or_default()
}

pub fn read_targets(root: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    let mut level: Vec<PathBuf> = vec![root.to_path_buf()];
    for depth in 0..=MAX_DEPTH {
        let mut next = Vec::new();
        for path in level {
            if found.len() >= MAX_ENTRIES {
                return found;
            }
            let Some(is_dir) = plain_entry(&path) else {
                continue;
            };
            if is_dir && depth < MAX_DEPTH {
                next.extend(children(&path));
            }
            found.push(path);
        }
        level = next;
    }
    found
}

pub fn ensure_read_tree(root: &Path, trustee: &[u8]) -> Result<usize> {
    let targets = read_targets(root);
    for target in &targets {
        ensure_read_access(target, trustee)
            .context("failed to let the sandbox account read a read-only folder")?;
    }
    Ok(targets.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::write_grant::{read_mask, write_mask, WriteSid};
    use std::process::Command;

    fn scratch(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-sbx-read-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn icacls(path: &Path, extra: &[&str]) -> String {
        let output = Command::new("icacls")
            .arg(path)
            .args(extra)
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    fn private_like_the_engine(path: &Path) {
        let user = std::env::var("USERNAME").unwrap();
        icacls(
            path,
            &["/inheritance:r", "/grant:r", &format!("{user}:(F)")],
        );
    }

    fn trustee() -> Vec<u8> {
        let sid = WriteSid::for_path(Path::new(r"C:\ellmgate-read-grant-test")).unwrap();
        sid.both()[1].to_vec()
    }

    fn grants(path: &Path, trustee: &[u8], mask: u32) -> bool {
        crate::write_grant::grants_mask(path, trustee, mask).unwrap()
    }

    #[test]
    fn every_entry_under_a_protected_tree_becomes_readable_but_never_writable() {
        let root = scratch("tree");
        let run = root.join("harness-check-0123");
        std::fs::create_dir_all(&run).unwrap();
        let script = run.join("lint.sh");
        std::fs::write(&script, "exit 0\n").unwrap();
        for path in [&root, &run, &script] {
            private_like_the_engine(path);
        }
        let sid = trustee();
        assert!(!grants(&script, &sid, read_mask()));
        assert_eq!(ensure_read_tree(&root, &sid).unwrap(), 3);
        for path in [&root, &run, &script] {
            assert!(grants(path, &sid, read_mask()), "{}", path.display());
            assert!(!grants(path, &sid, write_mask()), "{}", path.display());
        }
        let after = icacls(&script, &[]);
        assert_eq!(ensure_read_tree(&root, &sid).unwrap(), 3);
        assert_eq!(
            icacls(&script, &[]),
            after,
            "a second grant changes nothing"
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_junction_inside_the_tree_is_not_followed() {
        let root = scratch("junction");
        let outside = scratch("junction-target");
        let secret = outside.join("secret.txt");
        std::fs::write(&secret, "x").unwrap();
        let link = root.join("link");
        let made = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let sid = trustee();
        let granted = read_targets(&root);
        assert_eq!(granted, vec![root.clone()]);
        ensure_read_tree(&root, &sid).unwrap();
        assert!(!grants(&outside, &sid, read_mask()));
        assert!(!grants(&secret, &sid, read_mask()));
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(outside);
    }

    #[test]
    fn a_missing_folder_grants_nothing() {
        let root = scratch("missing").join("absent");
        assert!(read_targets(&root).is_empty());
        assert_eq!(ensure_read_tree(&root, &trustee()).unwrap(), 0);
    }

    #[test]
    fn the_walk_stops_at_its_depth_and_entry_limits() {
        let root = scratch("limits");
        let deep = root.join("a").join("b").join("c").join("d");
        std::fs::create_dir_all(&deep).unwrap();
        let targets = read_targets(&root);
        assert!(targets.contains(&root.join("a").join("b").join("c")));
        assert!(!targets.contains(&deep));
        let wide = scratch("wide");
        for index in 0..300 {
            std::fs::write(wide.join(format!("{index}.txt")), "x").unwrap();
        }
        assert_eq!(read_targets(&wide).len(), MAX_ENTRIES);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(wide);
    }
}
