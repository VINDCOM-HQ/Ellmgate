use serde::{Deserialize, Serialize};

use crate::common::ModelRef;
use crate::session::PlanItem;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiffStats {
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LineWindow {
    pub first: u64,
    pub last: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadMetadata {
    pub preview: String,
    pub truncated: bool,
    pub lines: LineWindow,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteMetadata {
    pub file_path: String,
    pub existed: bool,
    pub diff: String,
    pub diff_stats: DiffStats,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OfficeWriteMetadata {
    pub file_path: String,
    pub existed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditMetadata {
    pub file_path: String,
    pub diff: String,
    pub diff_stats: DiffStats,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileMatchMetadata {
    pub count: u64,
    pub total: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GrepMetadata {
    pub matches: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShellMetadata {
    pub output: String,
    pub exit_code: Option<i32>,
    pub description: String,
    pub cwd: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TodoMetadata {
    pub todos: Vec<PlanItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CountMetadata {
    pub count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PatchedFileChange {
    Add,
    Update,
    Delete,
    Move,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchedFile {
    pub file_path: String,
    pub relative_path: String,
    pub change: PatchedFileChange,
    pub diff: String,
    pub before: String,
    pub after: String,
    pub diff_stats: DiffStats,
    pub move_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyPatchMetadata {
    pub diff: String,
    pub files: Vec<PatchedFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RememberMetadata {
    pub fact_id: String,
    pub hall: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecallMetadata {
    pub count: u64,
    pub halls: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuestionMetadata {
    pub answers: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskMetadata {
    pub session_id: String,
    pub model: ModelRef,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeammateStatus {
    Completed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeammateOutcome {
    pub description: String,
    pub agent_name: String,
    pub session_id: Option<String>,
    pub status: TeammateStatus,
    pub failure: Option<TeammateFailureCode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeammateFailureCode {
    TeammateFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeammatesMetadata {
    pub teammates: Vec<TeammateOutcome>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpCallMetadata {
    pub is_error: bool,
    pub inventory_stale: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ToolMetadata {
    Read(ReadMetadata),
    Write(WriteMetadata),
    OfficeWrite(OfficeWriteMetadata),
    Edit(EditMetadata),
    Glob(FileMatchMetadata),
    List(FileMatchMetadata),
    Grep(GrepMetadata),
    Shell(ShellMetadata),
    Todo(TodoMetadata),
    SessionSearch(CountMetadata),
    ApplyPatch(ApplyPatchMetadata),
    Remember(RememberMetadata),
    Recall(RecallMetadata),
    Question(QuestionMetadata),
    Task(TaskMetadata),
    Teammates(TeammatesMetadata),
    Mcp(McpCallMetadata),
}

impl ToolMetadata {
    pub const KINDS: [&'static str; 17] = [
        "read",
        "write",
        "office_write",
        "edit",
        "glob",
        "list",
        "grep",
        "shell",
        "todo",
        "session_search",
        "apply_patch",
        "remember",
        "recall",
        "question",
        "task",
        "teammates",
        "mcp",
    ];

    pub fn edited_paths(&self) -> Vec<&str> {
        match self {
            Self::Write(write) => vec![write.file_path.as_str()],
            Self::OfficeWrite(office) => vec![office.file_path.as_str()],
            Self::Edit(edit) => vec![edit.file_path.as_str()],
            Self::ApplyPatch(patch) => patch
                .files
                .iter()
                .map(|file| file.file_path.as_str())
                .collect(),
            _ => Vec::new(),
        }
    }

    pub fn file_diff(&self) -> Option<(&str, &str)> {
        match self {
            Self::Write(write) => Some((write.file_path.as_str(), write.diff.as_str())),
            Self::Edit(edit) => Some((edit.file_path.as_str(), edit.diff.as_str())),
            _ => None,
        }
    }

    pub fn child_session_id(&self) -> Option<&str> {
        match self {
            Self::Task(task) => Some(task.session_id.as_str()),
            _ => None,
        }
    }
}
