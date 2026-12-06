use ellmgate_engine_api::event_data::{
    InstructionsSyncAction, InstructionsSyncFailure, WorkspaceInstructionsSyncedEvent,
};

fn present(value: &str) -> Option<&str> {
    Some(value).filter(|value| !value.is_empty())
}

fn folder_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
}

fn failure_text(reason: InstructionsSyncFailure) -> &'static str {
    match reason {
        InstructionsSyncFailure::UnsafeTarget => {
            "AGENTS.md is a symlink or a folder, so it was left alone."
        }
        InstructionsSyncFailure::LockFailed => "Another Ellmgate process is updating it.",
        InstructionsSyncFailure::ReadFailed => "The existing file could not be read.",
        InstructionsSyncFailure::BackupFailed => {
            "Your existing file could not be backed up, so it was left alone."
        }
        InstructionsSyncFailure::WriteFailed => "The new file could not be written.",
        InstructionsSyncFailure::ReplaceFailed => "The existing file could not be replaced.",
        InstructionsSyncFailure::StateFailed => "Ellmgate could not record the update.",
    }
}

pub(crate) fn agents_md_notice(event: &WorkspaceInstructionsSyncedEvent) -> Option<String> {
    let worktree = folder_name(present(&event.worktree_path)?);
    let template = present(&event.template_name).unwrap_or("your organisation's template");
    match event.action {
        InstructionsSyncAction::Replaced => {
            let backup = event
                .backup_path
                .as_deref()
                .and_then(present)
                .map(|path| format!(" Your previous file was saved to {path}."))
                .unwrap_or_default();
            Some(format!(
                "AGENTS.md in {worktree} was replaced with {template}.{backup}"
            ))
        }
        InstructionsSyncAction::Failed => {
            let reason = event
                .reason
                .map(|reason| format!(" {}", failure_text(reason)))
                .unwrap_or_default();
            Some(format!(
                "AGENTS.md in {worktree} could not be updated to {template}.{reason}"
            ))
        }
        InstructionsSyncAction::Created | InstructionsSyncAction::Updated => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synced(action: InstructionsSyncAction, worktree: &str) -> WorkspaceInstructionsSyncedEvent {
        WorkspaceInstructionsSyncedEvent {
            action,
            worktree_path: worktree.to_string(),
            template_name: String::from("Eng"),
            backup_path: None,
            backup_dir: None,
            reason: None,
        }
    }

    #[test]
    fn routine_updates_and_plain_creation_stay_quiet() {
        assert_eq!(
            agents_md_notice(&synced(InstructionsSyncAction::Updated, "/r/shop")),
            None
        );
        assert_eq!(
            agents_md_notice(&synced(InstructionsSyncAction::Created, "/r/shop")),
            None
        );
    }

    #[test]
    fn a_replacement_names_the_backup_path() {
        let replaced = WorkspaceInstructionsSyncedEvent {
            backup_path: Some(String::from("/data/agents-md/backups/k/x.AGENTS.md")),
            ..synced(InstructionsSyncAction::Replaced, "/r/shop/")
        };
        let notice = agents_md_notice(&replaced).unwrap_or_default();
        assert!(notice.contains("in shop"));
        assert!(notice.contains("/data/agents-md/backups/k/x.AGENTS.md"));
    }

    #[test]
    fn a_windows_worktree_reports_its_folder_name() {
        let notice = agents_md_notice(&synced(InstructionsSyncAction::Failed, "C:\\code\\shop"))
            .unwrap_or_default();
        assert!(notice.contains("in shop "));
    }

    #[test]
    fn failures_carry_their_reason() {
        let failed = WorkspaceInstructionsSyncedEvent {
            reason: Some(InstructionsSyncFailure::UnsafeTarget),
            ..synced(InstructionsSyncAction::Failed, "/r/shop")
        };
        let notice = agents_md_notice(&failed).unwrap_or_default();
        assert!(notice.contains("symlink"));
        let backup = WorkspaceInstructionsSyncedEvent {
            reason: Some(InstructionsSyncFailure::BackupFailed),
            ..synced(InstructionsSyncAction::Failed, "/r/shop")
        };
        assert!(
            agents_md_notice(&backup)
                .unwrap_or_default()
                .contains("could not be backed up")
        );
        assert_eq!(
            agents_md_notice(&synced(InstructionsSyncAction::Failed, "")),
            None
        );
    }
}
