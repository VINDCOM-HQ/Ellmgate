#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ExecClass {
    Interpreter,
    InlineCode,
    ScriptCommitted,
    ScriptSessionWritten,
    ScriptOther,
    ProjectRunner,
    PackageManager,
    Unknown,
    Relocated,
    Opaque,
    CodeLoading,
    Detached,
}

impl ExecClass {
    pub const ALL: [ExecClass; 12] = [
        ExecClass::Interpreter,
        ExecClass::InlineCode,
        ExecClass::ScriptCommitted,
        ExecClass::ScriptSessionWritten,
        ExecClass::ScriptOther,
        ExecClass::ProjectRunner,
        ExecClass::PackageManager,
        ExecClass::Unknown,
        ExecClass::Relocated,
        ExecClass::Opaque,
        ExecClass::CodeLoading,
        ExecClass::Detached,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ExecClass::Interpreter => "interpreter",
            ExecClass::InlineCode => "inline_code",
            ExecClass::ScriptCommitted => "script_committed",
            ExecClass::ScriptSessionWritten => "script_session_written",
            ExecClass::ScriptOther => "script_other",
            ExecClass::ProjectRunner => "project_runner",
            ExecClass::PackageManager => "package_manager",
            ExecClass::Unknown => "unknown",
            ExecClass::Relocated => "relocated",
            ExecClass::Opaque => "opaque",
            ExecClass::CodeLoading => "code_loading",
            ExecClass::Detached => "detached",
        }
    }

    pub fn from_name(name: &str) -> Option<ExecClass> {
        ExecClass::ALL
            .into_iter()
            .find(|class| class.name() == name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptTrust {
    CommittedBeforeSession,
    SessionWritten,
    Other,
}

impl ScriptTrust {
    pub fn class(self) -> ExecClass {
        match self {
            ScriptTrust::CommittedBeforeSession => ExecClass::ScriptCommitted,
            ScriptTrust::SessionWritten => ExecClass::ScriptSessionWritten,
            ScriptTrust::Other => ExecClass::ScriptOther,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    ByName,
    Trusted(String),
    Untrusted(String),
    Written(String),
}

impl Resolution {
    pub fn relocated(&self) -> bool {
        matches!(self, Resolution::Untrusted(_) | Resolution::Written(_))
    }

    pub fn path(&self) -> Option<&str> {
        match self {
            Resolution::ByName => None,
            Resolution::Trusted(path) | Resolution::Untrusted(path) | Resolution::Written(path) => {
                Some(path)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RepositoryCode {
    None,
    Config,
    Hooks,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramUse {
    pub name: String,
    pub path: Option<String>,
    pub class: ExecClass,
}
