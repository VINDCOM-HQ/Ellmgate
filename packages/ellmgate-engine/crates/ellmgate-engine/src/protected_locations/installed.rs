use std::path::{Path, PathBuf};

pub(super) const SHARED_SYSTEM_FOLDERS: [&str; 8] = [
    "/usr/bin",
    "/usr/sbin",
    "/usr/lib",
    "/usr/local/bin",
    "/usr/local/lib",
    "/bin",
    "/sbin",
    "/lib",
];

pub(super) fn installed_program_entries() -> Vec<PathBuf> {
    let Some(folder) = installed_program_folder() else {
        return Vec::new();
    };
    let text = folder.to_string_lossy().replace('\\', "/");
    let named_bin = folder.file_name().is_some_and(|name| {
        matches!(
            name.to_string_lossy().to_ascii_lowercase().as_str(),
            "bin" | "sbin"
        )
    });
    let others = std::fs::read_dir(&folder).is_ok_and(|entries| {
        entries.flatten().any(|entry| {
            !entry
                .file_name()
                .to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("ellmgate")
        })
    });
    if !SHARED_SYSTEM_FOLDERS.contains(&text.as_str()) && !named_bin && !others {
        return vec![folder];
    }
    std::fs::read_dir(&folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name().is_some_and(|name| {
                        name.to_string_lossy()
                            .to_ascii_lowercase()
                            .starts_with("ellmgate")
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

const INSTALL_ROOTS: [&str; 6] = ["/usr", "/opt", "/Applications", "/Library", "/snap", "/nix"];
const INSTALL_VARIABLES: [&str; 3] = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"];

fn installed_in(path: &Path) -> bool {
    let text = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let variables = INSTALL_VARIABLES
        .iter()
        .filter_map(|name| std::env::var(name).ok());
    let local_programs = std::env::var("LOCALAPPDATA")
        .ok()
        .map(|root| format!("{root}/Programs"));
    INSTALL_ROOTS
        .iter()
        .map(|root| (*root).to_string())
        .chain(variables)
        .chain(local_programs)
        .map(|root| root.replace('\\', "/").to_ascii_lowercase())
        .any(|root| text == root || text.starts_with(&format!("{root}/")))
}

pub(super) fn installed_program_folder() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    ellmgate_process_self::image_path()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))
        .filter(|folder| installed_in(folder))
}
