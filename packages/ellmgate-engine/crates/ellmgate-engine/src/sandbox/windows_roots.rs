use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protects {
    UserProfile,
    RoamingAppData,
    LocalAppData,
    ProgramFiles,
    WindowsFolder,
    ManagedConfiguration,
    SandboxScratch,
    EngineProgram,
    SandboxHelper,
    ProtectedLocation,
}

impl Protects {
    fn describe(self) -> &'static str {
        match self {
            Self::UserProfile => "the user profile folder",
            Self::RoamingAppData => "the roaming application data folder",
            Self::LocalAppData => "the local application data folder",
            Self::ProgramFiles => "a Program Files folder",
            Self::WindowsFolder => "the Windows folder",
            Self::ManagedConfiguration => "the managed configuration folder",
            Self::SandboxScratch => "the folder holding the sandbox scratch folders",
            Self::EngineProgram => "the folder holding the Ellmgate engine",
            Self::SandboxHelper => "the folder holding the Windows sandbox helper",
            Self::ProtectedLocation => "an Ellmgate data folder or a credential store",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Protected {
    pub path: String,
    pub protects: Protects,
}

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

fn refusal(root: &str, what: &str) -> String {
    format!(
        "the sandbox would let commands write {root}, which is or contains {what}; choose a narrower workspace or allowed path"
    )
}

pub fn refuse_covering_roots(roots: &[String], protected: &[Protected]) -> Result<(), String> {
    for root in roots {
        if is_drive_root(root) {
            return Err(refusal(root, "a whole drive"));
        }
        if let Some(found) = protected.iter().find(|entry| covers(root, &entry.path)) {
            return Err(refusal(root, found.protects.describe()));
        }
    }
    Ok(())
}

fn resolved_forms(path: &str) -> Vec<String> {
    let literal = path.to_string();
    match dunce::canonicalize(path) {
        Ok(resolved) => {
            let resolved = resolved.to_string_lossy().into_owned();
            if normalised(&resolved) == normalised(&literal) {
                vec![literal]
            } else {
                vec![literal, resolved]
            }
        }
        Err(_) => vec![literal],
    }
}

pub fn resolved_roots(roots: &[String]) -> Vec<String> {
    roots.iter().flat_map(|root| resolved_forms(root)).collect()
}

pub struct Locations<'a> {
    pub provisioned: &'a Path,
    pub scratch: &'a Path,
    pub machine_managed: Option<&'a Path>,
    pub engine_program: Option<&'a Path>,
    pub sandbox_helper: Option<&'a Path>,
    pub built_in: &'a [PathBuf],
}

const KNOWN_FOLDERS: [(&str, Protects); 7] = [
    ("USERPROFILE", Protects::UserProfile),
    ("APPDATA", Protects::RoamingAppData),
    ("LOCALAPPDATA", Protects::LocalAppData),
    ("ProgramFiles", Protects::ProgramFiles),
    ("ProgramFiles(x86)", Protects::ProgramFiles),
    ("ProgramW6432", Protects::ProgramFiles),
    ("SystemRoot", Protects::WindowsFolder),
];

fn windows_parent(path: &Path) -> Option<PathBuf> {
    let text = path.to_string_lossy().replace('/', "\\");
    let (parent, _) = text.trim_end_matches('\\').rsplit_once('\\')?;
    if parent.is_empty() {
        None
    } else if parent.len() == 2 && parent.ends_with(':') {
        Some(PathBuf::from(format!("{parent}\\")))
    } else {
        Some(PathBuf::from(parent))
    }
}

fn folder_of(path: Option<&Path>) -> Option<PathBuf> {
    path.and_then(windows_parent)
}

pub fn protected_folders(
    locations: &Locations,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Vec<Protected> {
    let known = KNOWN_FOLDERS
        .iter()
        .chain(std::iter::once(&("WINDIR", Protects::WindowsFolder)))
        .filter_map(|(name, protects)| {
            lookup(name)
                .filter(|value| !value.trim().is_empty())
                .map(|value| (PathBuf::from(value), *protects))
        });
    let placed = [
        (
            Some(locations.provisioned.to_path_buf()),
            Protects::ManagedConfiguration,
        ),
        (
            locations.machine_managed.map(Path::to_path_buf),
            Protects::ManagedConfiguration,
        ),
        (windows_parent(locations.scratch), Protects::SandboxScratch),
        (folder_of(locations.engine_program), Protects::EngineProgram),
        (folder_of(locations.sandbox_helper), Protects::SandboxHelper),
    ]
    .into_iter()
    .filter_map(|(path, protects)| path.map(|path| (path, protects)))
    .chain(
        locations
            .built_in
            .iter()
            .map(|path| (path.clone(), Protects::ProtectedLocation)),
    );
    known
        .chain(placed)
        .flat_map(|(path, protects)| {
            resolved_forms(&path.to_string_lossy())
                .into_iter()
                .map(move |path| Protected { path, protects })
        })
        .collect()
}

pub fn helper_protected_paths(protected: &[Protected]) -> Vec<String> {
    protected
        .iter()
        .filter(|entry| {
            matches!(
                entry.protects,
                Protects::ManagedConfiguration
                    | Protects::EngineProgram
                    | Protects::ProtectedLocation
            )
        })
        .map(|entry| entry.path.clone())
        .fold(Vec::new(), |found: Vec<String>, path| {
            if found
                .iter()
                .any(|seen| normalised(seen) == normalised(&path))
            {
                found
            } else {
                found.into_iter().chain(std::iter::once(path)).collect()
            }
        })
}

#[cfg(test)]
#[path = "windows_roots_tests.rs"]
mod tests;
