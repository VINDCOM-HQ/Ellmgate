use std::fmt;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    EmptyPath,
    NullByte,
    RelativePath,
    ParentComponent,
    FilesystemRoot,
    ScratchRootItself,
    NotDirectChildOfScratchRoot,
    SymbolicLink,
    NotADirectory,
    ContainsWorkingDirectory,
    ContainsManifestDirectory,
    ContainsHomeDirectory,
    MissingToken,
    MarkerMissing,
    MarkerMismatch,
    Unresolvable,
    InvalidPrefix,
}

impl Refusal {
    pub fn describe(self) -> &'static str {
        match self {
            Self::EmptyPath => "the path is empty",
            Self::NullByte => "the path contains a null byte",
            Self::RelativePath => "the path is not absolute",
            Self::ParentComponent => "the path contains a parent-directory component",
            Self::FilesystemRoot => "the path is a filesystem root",
            Self::ScratchRootItself => "the path is the scratch root itself",
            Self::NotDirectChildOfScratchRoot => {
                "the path is not a direct child of the scratch root"
            }
            Self::SymbolicLink => "the path is a symbolic link or junction",
            Self::NotADirectory => "the path is not a directory",
            Self::ContainsWorkingDirectory => "the path contains the current working directory",
            Self::ContainsManifestDirectory => "the path contains the crate manifest directory",
            Self::ContainsHomeDirectory => "the path contains the home directory",
            Self::MissingToken => "the scratch token is missing",
            Self::MarkerMissing => "the scratch marker is missing",
            Self::MarkerMismatch => "the scratch marker does not match",
            Self::Unresolvable => "the path cannot be resolved",
            Self::InvalidPrefix => "the scratch prefix is invalid",
        }
    }
}

#[derive(Debug)]
pub struct RemovalRefused {
    path: PathBuf,
    reason: Refusal,
}

impl RemovalRefused {
    pub(crate) fn new(path: &Path, reason: Refusal) -> Self {
        Self {
            path: path.to_path_buf(),
            reason,
        }
    }

    pub fn reason(&self) -> Refusal {
        self.reason
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl fmt::Display for RemovalRefused {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "refusing to remove {:?}: {}",
            self.path,
            self.reason.describe()
        )
    }
}

impl std::error::Error for RemovalRefused {}

impl From<RemovalRefused> for io::Error {
    fn from(refused: RemovalRefused) -> Self {
        io::Error::new(io::ErrorKind::InvalidInput, refused)
    }
}

pub fn refusal_of(error: &io::Error) -> Option<Refusal> {
    error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<RemovalRefused>())
        .map(RemovalRefused::reason)
}
