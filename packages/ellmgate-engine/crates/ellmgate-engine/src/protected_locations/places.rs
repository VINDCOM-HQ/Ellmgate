use std::path::{Path, PathBuf};

use super::{Category, Environment, Place, within};

const LINUX_SYSTEM: [&str; 11] = [
    "/bin", "/sbin", "/lib", "/lib64", "/usr", "/etc", "/boot", "/proc", "/sys", "/dev", "/var/lib",
];
const MACOS_SYSTEM: [&str; 8] = [
    "/System",
    "/Library",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/private/etc",
    "/Applications",
];
pub(super) const SYSTEM_EXCEPTIONS: [&str; 1] = ["/usr/local"];
const DEVICE_SINKS: [&str; 4] = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"];
const DEVICE_TREES: [&str; 2] = ["/dev/fd", "/dev/shm"];
const WINDOWS_SYSTEM_VARS: [&str; 3] = ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)"];

pub(crate) const HOME_CREDENTIAL_TREES: [&str; 6] = [
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
    ".config/gcloud",
];
pub(crate) const HOME_CREDENTIAL_FILES: [&str; 3] =
    [".docker/config.json", ".netrc", ".git-credentials"];
const WINDOWS_CREDENTIAL_TREES: [&str; 4] = [
    "Microsoft/Credentials",
    "Microsoft/Protect",
    "Microsoft/Crypto",
    "Microsoft/SystemCertificates",
];

const SHELL_STARTUP_FILES: [&str; 11] = [
    ".bashrc",
    ".bash_profile",
    ".bash_login",
    ".profile",
    ".zshrc",
    ".zshenv",
    ".zprofile",
    ".zlogin",
    ".config/fish/config.fish",
    ".gitconfig",
    ".config/git/config",
];
const POWERSHELL_PROFILE_FOLDERS: [&str; 3] = [
    "Documents/PowerShell",
    "Documents/WindowsPowerShell",
    ".config/powershell",
];
const AUTOSTART_TREES: [&str; 3] = [
    ".config/autostart",
    "Library/LaunchAgents",
    ".config/systemd/user",
];
const MACHINE_AUTOSTART_TREES: [&str; 2] = ["/Library/LaunchAgents", "/Library/LaunchDaemons"];
const WINDOWS_STARTUP: &str = "Microsoft/Windows/Start Menu/Programs/Startup";
const GIT_SEGMENTS: [&str; 2] = [".git/hooks", ".git/config"];

type CategorisedPlaces = Vec<(Place, Category)>;

#[derive(Clone, Copy)]
enum Shape {
    Tree,
    File,
}

impl Shape {
    fn place(self, key: String) -> Place {
        match self {
            Self::Tree => Place::Tree(key),
            Self::File => Place::File(key),
        }
    }
}

impl Environment {
    fn protected_sources(&self) -> Vec<(PathBuf, Shape, Category)> {
        let mut sources: Vec<(PathBuf, Shape, Category)> = self
            .ellmgate
            .iter()
            .map(|path| (path.clone(), Shape::Tree, Category::Ellmgate))
            .collect();
        sources.extend(
            self.system_paths()
                .into_iter()
                .map(|path| (path, Shape::Tree, Category::System)),
        );
        sources.extend(
            HOME_CREDENTIAL_TREES
                .iter()
                .map(|path| (self.home.join(path), Shape::Tree, Category::Credentials)),
        );
        sources.extend(
            HOME_CREDENTIAL_FILES
                .iter()
                .map(|path| (self.home.join(path), Shape::File, Category::Credentials)),
        );
        if self.os == "macos" {
            sources.push((
                self.home.join("Library/Keychains"),
                Shape::Tree,
                Category::Credentials,
            ));
        }
        if let Some(roaming) = self.var("APPDATA").filter(|_| self.windows()) {
            sources.extend(WINDOWS_CREDENTIAL_TREES.iter().map(|path| {
                (
                    Path::new(roaming).join(path),
                    Shape::Tree,
                    Category::Credentials,
                )
            }));
        }
        sources
    }

    pub(super) fn protected_places(&self) -> (CategorisedPlaces, CategorisedPlaces) {
        let sources = self.protected_sources();
        let mut places: CategorisedPlaces = sources
            .iter()
            .map(|(path, shape, category)| (shape.place(self.place_key(path)), *category))
            .collect();
        let (system_aliases, aliases): (CategorisedPlaces, CategorisedPlaces) = sources
            .iter()
            .filter_map(|(path, shape, category)| {
                self.alias_key(path)
                    .map(|key| (shape.place(key), *category))
            })
            .partition(|(_, category)| self.os == "macos" && *category == Category::System);
        places.extend(system_aliases);
        (places, aliases)
    }

    fn system_paths(&self) -> Vec<PathBuf> {
        match self.os {
            "windows" => WINDOWS_SYSTEM_VARS
                .iter()
                .filter_map(|name| self.var(name))
                .map(PathBuf::from)
                .collect(),
            "macos" => MACOS_SYSTEM.iter().map(PathBuf::from).collect(),
            _ => LINUX_SYSTEM.iter().map(PathBuf::from).collect(),
        }
    }

    pub(super) fn persistence_places(&self) -> Vec<Place> {
        let mut places: Vec<Place> = SHELL_STARTUP_FILES
            .iter()
            .map(|path| Place::File(self.home_join(path)))
            .collect();
        places.extend(
            POWERSHELL_PROFILE_FOLDERS
                .iter()
                .map(|path| Place::Profile(self.home_join(path))),
        );
        places.extend(
            AUTOSTART_TREES
                .iter()
                .map(|path| Place::Tree(self.home_join(path))),
        );
        if self.os == "macos" {
            places.extend(
                MACHINE_AUTOSTART_TREES
                    .iter()
                    .map(|path| Place::Tree(self.place_key(Path::new(path)))),
            );
        }
        if let Some(roaming) = self.var("APPDATA").filter(|_| self.windows()) {
            places.push(Place::Tree(
                self.place_key(&Path::new(roaming).join(WINDOWS_STARTUP)),
            ));
        }
        places.extend(GIT_SEGMENTS.iter().map(|segment| Place::Segment(segment)));
        places
    }

    pub(super) fn excepted(&self, target: &str) -> bool {
        self.exceptions
            .iter()
            .any(|exception| within(target, exception))
    }

    pub(super) fn device_sink(&self, target: &str) -> bool {
        !self.windows()
            && (DEVICE_SINKS.contains(&target)
                || DEVICE_TREES
                    .iter()
                    .any(|tree| target.starts_with(&format!("{tree}/"))))
    }
}
