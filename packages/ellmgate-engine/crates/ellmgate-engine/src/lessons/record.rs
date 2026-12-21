use serde::{Deserialize, Serialize};

use super::kinds::LessonKind;

pub(crate) const LIFETIME_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const ID_PREFIX: &str = "lsn_";
const ID_HEX_CHARS: usize = 16;
const RETIRE_AFTER_LOSSES: u16 = 2;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Evidence {
    pub loop_id: String,
    pub session_id: String,
    pub candidate: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Provenance {
    pub persona: String,
    pub harness_version: u64,
    pub model: String,
    pub provider: String,
    pub date: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LessonStatus {
    Pending,
    Kept,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Lesson {
    pub id: String,
    pub workspace: String,
    pub persona: String,
    pub kind: LessonKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    pub status: LessonStatus,
    pub evidence: Evidence,
    pub provenance: Provenance,
    pub created_at: u64,
    pub updated_at: u64,
    pub expires_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_at: Option<u64>,
    pub wins: u16,
    pub losses: u16,
    pub retired: bool,
}

impl Lesson {
    pub(crate) fn expired(&self, now: u64) -> bool {
        self.expires_at <= now
    }

    pub(crate) fn retirement_due(&self) -> bool {
        self.losses >= RETIRE_AFTER_LOSSES && self.losses > self.wins
    }

    pub(crate) fn balance(&self) -> i32 {
        i32::from(self.wins) - i32::from(self.losses)
    }

    pub(crate) fn usable(&self) -> bool {
        self.status == LessonStatus::Kept && !self.retired
    }

    pub(crate) fn note(&self) -> String {
        super::kinds::note(self.kind, self.subject.as_deref())
    }

    pub(crate) fn cue(&self) -> String {
        super::kinds::cue(self.kind, self.subject.as_deref())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LessonDraft {
    pub kind: LessonKind,
    pub subject: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LessonRejection {
    Subject,
    NotApplied,
    InstructionFile,
    HiddenCharacter,
    NonAscii,
    ForbiddenCharacter,
    Link,
    Secret,
    PersonalData,
    Instruction(super::injection::Finding),
    Disabled,
    Unreadable,
    Storage,
}

impl LessonRejection {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Subject => "subject",
            Self::NotApplied => "subject_not_applied",
            Self::InstructionFile => "instruction_file",
            Self::HiddenCharacter => "hidden_character",
            Self::NonAscii => "non_ascii",
            Self::ForbiddenCharacter => "forbidden_character",
            Self::Link => "link",
            Self::Secret => "secret",
            Self::PersonalData => "personal_data",
            Self::Instruction(finding) => finding.code(),
            Self::Disabled => "disabled",
            Self::Unreadable => "unreadable",
            Self::Storage => "storage_unavailable",
        }
    }
}

pub(crate) fn is_lesson_id(id: &str) -> bool {
    id.strip_prefix(ID_PREFIX).is_some_and(|hex| {
        hex.len() == ID_HEX_CHARS
            && hex
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub(crate) fn new_id() -> String {
    let uuid = crate::id_mint::uuid_v4().replace('-', "");
    format!(
        "{ID_PREFIX}{}",
        uuid.chars().take(ID_HEX_CHARS).collect::<String>()
    )
}

pub(crate) fn checked_subject(raw: &str, applied: &[String]) -> Result<(), LessonRejection> {
    if super::kinds::Area::named(raw).is_some() {
        return Ok(());
    }
    super::text::subject_path(raw)?;
    if applied.iter().any(|path| path == raw) {
        Ok(())
    } else {
        Err(LessonRejection::NotApplied)
    }
}

#[cfg(test)]
pub(crate) fn pending_sample(id: &str, workspace: &str, persona: &str, now: u64) -> Lesson {
    Lesson {
        id: id.to_string(),
        workspace: workspace.to_string(),
        persona: persona.to_string(),
        kind: LessonKind::AddRegressionTest,
        subject: Some(String::from("tests")),
        status: LessonStatus::Pending,
        evidence: Evidence {
            loop_id: String::from("lp_sample"),
            session_id: String::from("sn_sample"),
            candidate: 1,
        },
        provenance: Provenance {
            persona: persona.to_string(),
            harness_version: 1,
            model: String::from("model"),
            provider: String::from("provider"),
            date: now,
        },
        created_at: now,
        updated_at: now,
        expires_at: now + LIFETIME_MS,
        kept_at: None,
        wins: 0,
        losses: 0,
        retired: false,
    }
}

#[cfg(test)]
#[path = "record_tests.rs"]
mod tests;
