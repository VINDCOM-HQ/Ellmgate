use crate::config;

pub(crate) fn serve_credential_file() -> std::path::PathBuf {
    config::state_dir().join(crate::serve_credential::FILE_NAME)
}
