use super::*;
use crate::ipc_error::IpcError;

struct Scratch {
    root: PathBuf,
}

impl Scratch {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-open-workspace-path-{label}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(root.join("workspace").join("src")).unwrap();
        std::fs::create_dir_all(root.join("outside")).unwrap();
        std::fs::write(root.join("workspace").join("src").join("notes.md"), "notes").unwrap();
        std::fs::write(root.join("outside").join("run.cmd"), "echo pwned").unwrap();
        Self { root }
    }

    fn workspace(&self) -> String {
        self.root.join("workspace").to_string_lossy().into_owned()
    }

    fn outside_file(&self) -> String {
        self.root
            .join("outside")
            .join("run.cmd")
            .to_string_lossy()
            .into_owned()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn link_dir(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(target, link).is_ok()
            || std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .map(|output| output.status.success())
                .unwrap_or(false)
    }
}

#[test]
fn open_workspace_path_accepts_a_file_inside_the_workspace() {
    let scratch = Scratch::new("inside");
    let absolute = scratch
        .root
        .join("workspace")
        .join("src")
        .join("notes.md")
        .to_string_lossy()
        .into_owned();
    let resolved = resolve_inside_workspace(&absolute, &scratch.workspace()).unwrap();
    assert!(resolved.ends_with(Path::new("src").join("notes.md")));
    let relative = resolve_inside_workspace("src/notes.md", &scratch.workspace()).unwrap();
    assert_eq!(relative, resolved);
}

#[test]
fn open_workspace_path_refuses_a_file_outside_the_workspace() {
    let scratch = Scratch::new("outside");
    assert_eq!(
        resolve_inside_workspace(&scratch.outside_file(), &scratch.workspace()),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
}

#[test]
fn open_workspace_path_refuses_a_parent_directory_escape() {
    let scratch = Scratch::new("traversal");
    let escape = Path::new(&scratch.workspace())
        .join("src")
        .join("..")
        .join("..")
        .join("outside")
        .join("run.cmd")
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        resolve_inside_workspace(&escape, &scratch.workspace()),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
    assert_eq!(
        resolve_inside_workspace("../outside/run.cmd", &scratch.workspace()),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
}

#[test]
fn open_workspace_path_refuses_a_symlink_or_junction_escape() {
    let scratch = Scratch::new("symlink");
    let link = Path::new(&scratch.workspace()).join("linked");
    assert!(
        link_dir(&scratch.root.join("outside"), &link),
        "the test could not create a link"
    );
    let through_link = link.join("run.cmd").to_string_lossy().into_owned();
    assert_eq!(
        resolve_inside_workspace(&through_link, &scratch.workspace()),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
}

#[test]
fn open_workspace_path_refuses_network_and_device_paths() {
    let scratch = Scratch::new("unc");
    for path in [
        "\\\\attacker.example\\share\\run.cmd",
        "//attacker.example/share/run.cmd",
        "\\\\?\\UNC\\attacker.example\\share\\run.cmd",
        "\\\\.\\pipe\\name",
    ] {
        assert_eq!(
            resolve_inside_workspace(path, &scratch.workspace()),
            Err(IpcError::new(OUTSIDE_WORKSPACE)),
            "{path}"
        );
    }
    assert_eq!(
        resolve_inside_workspace("notes.md", "\\\\attacker.example\\share"),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
}

#[test]
fn open_workspace_path_refuses_another_drive_or_root() {
    let scratch = Scratch::new("drive");
    let elsewhere = if cfg!(windows) {
        "Z:\\elsewhere\\run.cmd"
    } else {
        "/etc/hosts"
    };
    assert!(resolve_inside_workspace(elsewhere, &scratch.workspace()).is_err());
    let root = if cfg!(windows) { "C:\\" } else { "/" };
    assert_eq!(
        resolve_inside_workspace("Windows", root),
        Err(IpcError::new(OUTSIDE_WORKSPACE))
    );
    assert!(resolve_inside_workspace("src/notes.md", "relative/workspace").is_err());
    assert!(resolve_inside_workspace("", &scratch.workspace()).is_err());
}

#[test]
fn open_workspace_path_hands_the_opener_a_plain_drive_path() {
    assert_eq!(
        opener_path(Path::new("\\\\?\\C:\\work\\notes.md")),
        "C:\\work\\notes.md"
    );
    assert_eq!(opener_path(Path::new("/work/notes.md")), "/work/notes.md");
}
