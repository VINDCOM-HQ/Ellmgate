use anyhow::{bail, Result};
use std::path::{Path, PathBuf};

pub fn normalised(path: &str) -> String {
    let slashed = path.replace('/', "\\");
    let without_prefix = slashed
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| slashed.strip_prefix(r"\\?\").map(str::to_string))
        .unwrap_or(slashed);
    let trimmed = without_prefix.trim_end_matches('\\');
    let kept = if trimmed.len() == 2 && trimmed.ends_with(':') {
        format!("{trimmed}\\")
    } else {
        trimmed.to_string()
    };
    kept.to_lowercase()
}

pub fn is_drive_root(path: &str) -> bool {
    let key = normalised(path);
    if key.is_empty() || key == "\\" {
        return true;
    }
    let bytes = key.as_bytes();
    if key.len() == 3 && bytes[0].is_ascii_alphabetic() && &key[1..] == ":\\" {
        return true;
    }
    key.strip_prefix(r"\\")
        .is_some_and(|share| share.split('\\').filter(|part| !part.is_empty()).count() <= 2)
}

pub fn covers(root: &str, target: &str) -> bool {
    let root = normalised(root);
    let target = normalised(target);
    if root.is_empty() || target.is_empty() {
        return false;
    }
    if target == root {
        return true;
    }
    let prefix = if root.ends_with('\\') {
        root
    } else {
        format!("{root}\\")
    };
    target.starts_with(&prefix)
}

pub fn refuse_covering(roots: &[PathBuf], protected: &[PathBuf]) -> Result<()> {
    for root in roots {
        let text = root.to_string_lossy();
        if is_drive_root(&text) {
            bail!(
                "a writable folder is a whole drive; choose a narrower workspace or allowed path"
            );
        }
        if protected
            .iter()
            .any(|entry| covers(&text, &entry.to_string_lossy()))
        {
            bail!("a writable folder is or contains a folder the sandbox must protect (the user profile, application data, Program Files, Windows, the managed configuration or the Ellmgate programs); choose a narrower workspace or allowed path");
        }
    }
    Ok(())
}

pub fn refuse_broad_reads(reads: &[PathBuf], protected: &[PathBuf]) -> Result<()> {
    for read in reads {
        let text = read.to_string_lossy();
        if is_drive_root(&text) {
            bail!("a read-only folder is a whole drive; name the one folder the sandbox may read");
        }
        let contains_protected = protected.iter().any(|entry| {
            let entry = entry.to_string_lossy();
            covers(&text, &entry) && normalised(&text) != normalised(&entry)
        });
        if contains_protected {
            bail!("a read-only folder contains a folder the sandbox must protect; name the one folder the sandbox may read");
        }
    }
    Ok(())
}

const KNOWN_FOLDERS: [&str; 8] = [
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "SystemRoot",
    "WINDIR",
];

pub struct Inputs<'a> {
    pub passed: &'a [PathBuf],
    pub state_dir: &'a Path,
    pub helper: Option<&'a Path>,
    pub system_dir: Option<&'a Path>,
}

pub fn windows_parent(path: &Path) -> Option<PathBuf> {
    let text = path.to_string_lossy().replace('/', "\\");
    let (parent, _) = text.trim_end_matches('\\').rsplit_once('\\')?;
    let drive = parent.strip_prefix(r"\\?\").unwrap_or(parent);
    if parent.trim_matches('\\').is_empty() {
        None
    } else if drive.len() == 2 && drive.ends_with(':') {
        Some(PathBuf::from(format!("{parent}\\")))
    } else {
        Some(PathBuf::from(parent))
    }
}

pub fn protected_folders(inputs: &Inputs, lookup: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let known = KNOWN_FOLDERS
        .iter()
        .filter_map(|name| lookup(name))
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from);
    let placed = [
        windows_parent(inputs.state_dir),
        inputs.helper.and_then(windows_parent),
        inputs.system_dir.and_then(windows_parent),
    ]
    .into_iter()
    .flatten();
    known
        .chain(placed)
        .chain(inputs.passed.iter().cloned())
        .collect()
}

#[cfg(windows)]
pub fn with_resolved(paths: &[PathBuf]) -> Vec<PathBuf> {
    paths
        .iter()
        .flat_map(|path| {
            let resolved = std::fs::canonicalize(path).ok().filter(|resolved| {
                normalised(&resolved.to_string_lossy()) != normalised(&path.to_string_lossy())
            });
            std::iter::once(path.clone()).chain(resolved)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(name: &str) -> Option<String> {
        match name {
            "USERPROFILE" => Some(String::from(r"C:\Users\u")),
            "APPDATA" => Some(String::from(r"C:\Users\u\AppData\Roaming")),
            "LOCALAPPDATA" => Some(String::from(r"C:\Users\u\AppData\Local")),
            "ProgramFiles" => Some(String::from(r"C:\Program Files")),
            "SystemRoot" => Some(String::from(r"C:\Windows")),
            _ => None,
        }
    }

    fn protected() -> Vec<PathBuf> {
        protected_folders(
            &Inputs {
                passed: &[PathBuf::from(r"C:\Users\u\AppData\Local\Ellmgate\managed")],
                state_dir: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws"),
                helper: Some(Path::new(r"D:\apps\Ellmgate\ellmgate-sandbox.exe")),
                system_dir: Some(Path::new(r"C:\Windows\System32")),
            },
            &env,
        )
    }

    fn refused(root: &str) -> bool {
        refuse_covering(&[PathBuf::from(root)], &protected()).is_err()
    }

    #[test]
    fn whole_drives_and_share_roots_are_refused() {
        for root in [r"C:\", r"d:", r"\\?\E:\", r"\\server\share"] {
            assert!(refused(root), "{root}");
        }
    }

    #[test]
    fn protected_folders_and_every_folder_that_contains_one_are_refused() {
        for root in [
            r"C:\Users",
            r"C:\Users\u",
            r"C:\Users\u\AppData",
            r"C:\Users\u\AppData\Local",
            r"C:\Users\u\AppData\Roaming",
            r"C:\Users\u\AppData\Local\Ellmgate",
            r"C:\Users\u\AppData\Local\Ellmgate\managed",
            r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox",
            r"C:\Program Files",
            r"C:\Windows",
            r"D:\apps",
            r"D:\apps\Ellmgate",
        ] {
            assert!(refused(root), "{root}");
        }
    }

    #[test]
    fn project_folders_the_state_folder_and_lookalike_siblings_are_allowed() {
        for root in [
            r"C:\Users\u\source\repo",
            r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws",
            r"C:\Users\user",
            r"D:\apps2",
            r"\\server\share\project",
        ] {
            assert!(!refused(root), "{root}");
        }
    }

    const CHECKS: &str = r"C:\Users\u\AppData\Local\Ellmgate\data\harness-checks";

    fn with_checks() -> Vec<PathBuf> {
        protected()
            .into_iter()
            .chain(std::iter::once(PathBuf::from(CHECKS)))
            .collect()
    }

    fn read_refused(read: &str) -> bool {
        refuse_broad_reads(&[PathBuf::from(read)], &with_checks()).is_err()
    }

    #[test]
    fn the_engine_check_folder_may_be_read_although_no_command_may_write_it() {
        assert!(refuse_covering(&[PathBuf::from(CHECKS)], &with_checks()).is_err());
        assert!(!read_refused(CHECKS));
        assert!(!read_refused(r"C:\Users\u\source\repo\tools"));
    }

    #[test]
    fn a_read_folder_that_is_a_drive_or_contains_a_protected_folder_is_refused() {
        for read in [
            r"C:\",
            r"\\server\share",
            r"C:\Users\u",
            r"C:\Users\u\AppData\Local",
            r"C:\Users\u\AppData\Local\Ellmgate",
            r"C:\Users\u\AppData\Local\Ellmgate\data",
        ] {
            assert!(read_refused(read), "{read}");
        }
    }

    #[test]
    fn windows_parents_are_read_the_same_on_every_platform() {
        for (path, parent) in [
            (r"C:\Users\u\AppData", Some(r"C:\Users\u")),
            (r"C:\Users\u\AppData\", Some(r"C:\Users\u")),
            ("C:/Users/u/AppData", Some(r"C:\Users\u")),
            (r"C:\Users", Some(r"C:\")),
            (r"d:\apps", Some(r"d:\")),
            (r"\\?\C:\Users", Some(r"\\?\C:\")),
            (r"\\?\C:\Users\u", Some(r"\\?\C:\Users")),
            (r"\\server\share\project", Some(r"\\server\share")),
            (r"C:\", None),
            ("C:", None),
            (r"\apps", None),
            ("ellmgate-sandbox.exe", None),
            ("", None),
        ] {
            assert_eq!(
                windows_parent(Path::new(path)),
                parent.map(PathBuf::from),
                "{path}"
            );
        }
    }

    #[test]
    fn placed_folders_are_the_windows_parents_of_their_inputs() {
        let folders = protected_folders(
            &Inputs {
                passed: &[],
                state_dir: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws"),
                helper: Some(Path::new(r"D:\apps\Ellmgate\ellmgate-sandbox.exe")),
                system_dir: Some(Path::new(r"C:\Windows\System32")),
            },
            &|_| None,
        );
        assert_eq!(
            folders,
            vec![
                PathBuf::from(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox"),
                PathBuf::from(r"D:\apps\Ellmgate"),
                PathBuf::from(r"C:\Windows"),
            ]
        );
    }

    #[test]
    fn the_comparison_ignores_case_separators_and_the_long_path_prefix() {
        assert!(covers(r"\\?\c:\USERS", "C:/Users/u"));
        assert!(!covers(r"C:\Users\u", r"C:\Users"));
        assert_eq!(normalised(r"\\?\UNC\server\share\x\"), r"\\server\share\x");
    }
}
