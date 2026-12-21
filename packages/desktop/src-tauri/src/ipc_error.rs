use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum IpcErrorCode {
    InvalidRequest,
    EngineUnavailable,
    EngineNotLocal,
    ReplyTooLarge,
    PathOutsideWorkspace,
    FileNotFound,
    OpenFailed,
    LogUnavailable,
    AuditUnavailable,
    SettingsUnavailable,
    SandboxUnavailable,
    AutostartUnavailable,
    WindowUnavailable,
    PreviewAddressInvalid,
    PreviewUnavailable,
    TerminalUnavailable,
    TerminalRestricted,
}

impl IpcErrorCode {
    pub const fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "The request is not valid.",
            Self::EngineUnavailable => {
                "The Ellmgate engine is not running. Restart Ellmgate and try again."
            }
            Self::EngineNotLocal => "This action needs the local Ellmgate engine.",
            Self::ReplyTooLarge => "The engine reply was too large.",
            Self::PathOutsideWorkspace => "Only files inside the current workspace can be opened.",
            Self::FileNotFound => "The file could not be found.",
            Self::OpenFailed => "The file could not be opened.",
            Self::LogUnavailable => "The debug log could not be written.",
            Self::AuditUnavailable => "The audit event could not be recorded.",
            Self::SettingsUnavailable => "The desktop settings could not be read or saved.",
            Self::SandboxUnavailable => "The sandbox settings could not be read or saved.",
            Self::AutostartUnavailable => "Start at sign-in could not be changed.",
            Self::WindowUnavailable => "The main window is not available.",
            Self::PreviewAddressInvalid => {
                "Enter a project address on the local machine with a port."
            }
            Self::PreviewUnavailable => "The project preview could not be opened or closed.",
            Self::TerminalUnavailable => "The local terminal could not be reached.",
            Self::TerminalRestricted => {
                "The interactive terminal is unavailable under managed execution policy."
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub code: IpcErrorCode,
    pub message: String,
}

impl IpcError {
    pub fn new(code: IpcErrorCode) -> Self {
        Self {
            code,
            message: code.message().to_string(),
        }
    }

    pub fn because<E>(code: IpcErrorCode) -> impl FnOnce(E) -> Self {
        move |_| Self::new(code)
    }
}

impl From<IpcErrorCode> for IpcError {
    fn from(code: IpcErrorCode) -> Self {
        Self::new(code)
    }
}

impl std::fmt::Display for IpcError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for IpcError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_ipc_error_serialises_as_a_code_and_fixed_message() {
        let error = IpcError::new(IpcErrorCode::EngineUnavailable);
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({
                "code": "engine_unavailable",
                "message": "The Ellmgate engine is not running. Restart Ellmgate and try again."
            })
        );
    }

    #[test]
    fn every_code_has_a_message_without_internal_detail() {
        for code in [
            IpcErrorCode::InvalidRequest,
            IpcErrorCode::EngineUnavailable,
            IpcErrorCode::EngineNotLocal,
            IpcErrorCode::ReplyTooLarge,
            IpcErrorCode::PathOutsideWorkspace,
            IpcErrorCode::FileNotFound,
            IpcErrorCode::OpenFailed,
            IpcErrorCode::LogUnavailable,
            IpcErrorCode::AuditUnavailable,
            IpcErrorCode::SettingsUnavailable,
            IpcErrorCode::SandboxUnavailable,
            IpcErrorCode::AutostartUnavailable,
            IpcErrorCode::WindowUnavailable,
            IpcErrorCode::PreviewAddressInvalid,
            IpcErrorCode::PreviewUnavailable,
            IpcErrorCode::TerminalUnavailable,
            IpcErrorCode::TerminalRestricted,
        ] {
            let message = code.message();
            assert!(message.ends_with('.'), "{message}");
            assert!(
                !message.contains('/') && !message.contains('\\'),
                "{message}"
            );
        }
    }
}
