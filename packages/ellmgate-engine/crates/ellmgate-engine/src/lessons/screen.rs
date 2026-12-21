use ellmgate_platform_log::hygiene;
use serde_json::Value;

use super::injection::{self, ToolNames};
use super::record::{LessonDraft, LessonRejection, checked_subject};

fn screened_text(text: &str, config: &Value, tools: ToolNames<'_>) -> Result<(), LessonRejection> {
    if crate::security_seam::memory_rejection(text, config).is_some() {
        return Err(LessonRejection::Secret);
    }
    if hygiene::contains_personal_data(text) {
        return Err(LessonRejection::PersonalData);
    }
    match injection::finding(text, tools) {
        Some(found) => Err(LessonRejection::Instruction(found)),
        None => Ok(()),
    }
}

pub(crate) fn screen(
    draft: &LessonDraft,
    applied: &[String],
    config: &Value,
    tools: &[String],
) -> Result<(), LessonRejection> {
    let Some(subject) = draft.subject.as_deref() else {
        return Ok(());
    };
    checked_subject(subject, applied)?;
    screened_text(subject, config, ToolNames::Refused(tools))
}

pub(crate) fn screen_guidance(text: &str, config: &Value) -> Result<(), LessonRejection> {
    if super::text::has_hidden(text) {
        return Err(LessonRejection::HiddenCharacter);
    }
    let folded = super::text::folded(text);
    if folded.contains('`') || folded.contains('<') || folded.contains('>') {
        return Err(LessonRejection::ForbiddenCharacter);
    }
    if folded.contains("://") || folded.contains("www.") {
        return Err(LessonRejection::Link);
    }
    screened_text(text, config, ToolNames::Allowed)
}

#[cfg(test)]
#[path = "screen_tests.rs"]
mod tests;
