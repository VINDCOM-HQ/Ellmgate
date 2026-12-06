use ellmgate_engine_api::event_data::{
    SecretDetectionReason, SecretFinding, SecretFindingKind, SessionDlpRedactedEvent,
    SessionSecretDetectedEvent,
};

const POLICY_UNREADABLE_NOTICE: &str =
    "The security policy could not be read, so this message was not sent.";

pub(super) fn redaction_notice(event: &SessionDlpRedactedEvent) -> Option<String> {
    match event.redaction_count {
        0 => None,
        1 => Some(String::from(
            "1 sensitive value was redacted by policy before this reached the model.",
        )),
        count => Some(format!(
            "{count} sensitive values were redacted by policy before this reached the model."
        )),
    }
}

fn finding_text(finding: &SecretFinding) -> String {
    let what = match finding.kind {
        SecretFindingKind::DetectedSecret => "possible secret",
        SecretFindingKind::ConfiguredTerm => "restricted term",
        SecretFindingKind::CustomPattern => "restricted pattern",
        SecretFindingKind::ScanTruncated => "message too large to check completely",
    };
    if finding.kind == SecretFindingKind::ScanTruncated {
        return String::from(what);
    }
    if finding.occurrences > 1 {
        format!(
            "{what} (line {}, {} occurrences)",
            finding.line, finding.occurrences
        )
    } else {
        format!("{what} (line {})", finding.line)
    }
}

pub(super) fn secret_notice(event: &SessionSecretDetectedEvent) -> Option<String> {
    if event.reason == SecretDetectionReason::PolicyUnreadable {
        return Some(String::from(POLICY_UNREADABLE_NOTICE));
    }
    if event.findings.is_empty() {
        return None;
    }
    let listed: Vec<String> = event.findings.iter().map(finding_text).collect();
    let lead = if event.blocked == Some(true) {
        "This message was not sent"
    } else {
        "Check this message"
    };
    Some(format!("{lead}: {}.", listed.join(", ")))
}

#[cfg(test)]
#[path = "security_notice_tests.rs"]
mod tests;
