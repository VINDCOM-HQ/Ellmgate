use std::path::Path;

#[derive(Debug)]
pub enum ProtectedFileError {
    UntrustedFolder(anyhow::Error),
    Rejected(anyhow::Error),
}

impl ProtectedFileError {
    pub fn is_untrusted_folder(&self) -> bool {
        matches!(self, Self::UntrustedFolder(_))
    }

    pub fn into_inner(self) -> anyhow::Error {
        match self {
            Self::UntrustedFolder(error) | Self::Rejected(error) => error,
        }
    }
}

impl std::fmt::Display for ProtectedFileError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UntrustedFolder(error) => write!(
                formatter,
                "the folder that should hold a machine-scope file is not protected by an administrator: {error:#}"
            ),
            Self::Rejected(error) => write!(formatter, "{error:#}"),
        }
    }
}

impl std::error::Error for ProtectedFileError {}

pub fn read_protected_file_strict(
    path: &Path,
    max_bytes: u64,
) -> Result<Option<Vec<u8>>, ProtectedFileError> {
    let names = super::path_names(path).map_err(ProtectedFileError::Rejected)?;
    #[cfg(target_os = "windows")]
    super::platform::require_local_fixed_volume(path).map_err(ProtectedFileError::Rejected)?;
    super::platform::read(path, &names, max_bytes).map_err(|error| {
        if super::absent(path) {
            ProtectedFileError::UntrustedFolder(error)
        } else {
            ProtectedFileError::Rejected(error)
        }
    })
}

#[cfg(test)]
#[path = "machine_trust_strict_tests.rs"]
mod tests;
