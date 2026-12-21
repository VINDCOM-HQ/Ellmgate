use super::*;
use crate::session_export::{ExportsCommand, ShareCommand, ShareDialog};
use ellmgate_client::{
    CreateSessionExportRequest, EXPORTS_DISABLED_MESSAGE, ExportResult, ExportScope,
    SessionExportAudienceCandidates, SessionExportError, SessionExportList, SessionExportPolicy,
    SessionExportPreview, SessionExportReceipt,
};

pub const SESSION_EXPORT_COMMANDS: &[&str] = &["share", "exports"];

pub enum SessionExportEffect {
    SearchAudience {
        query: String,
    },
    Preview {
        session_id: String,
    },
    Export {
        session_id: String,
        request: CreateSessionExportRequest,
    },
    List {
        scope: ExportScope,
    },
    Revoke {
        export_id: String,
    },
}

pub enum SessionExportEvent {
    Audience {
        query: String,
        result: ExportResult<SessionExportAudienceCandidates>,
    },
    Preview(ExportResult<SessionExportPreview>),
    Exported(ExportResult<SessionExportReceipt>),
    Listed {
        scope: ExportScope,
        result: ExportResult<SessionExportList>,
    },
    Revoked(ExportResult<()>),
}

fn export_effect(effect: SessionExportEffect) -> Option<Effect> {
    Some(Effect::SessionExport(effect))
}

impl AppState {
    pub fn session_export_policy(&self) -> Option<&SessionExportPolicy> {
        self.session_export_policy
            .as_ref()
            .filter(|policy| policy.enabled)
    }

    pub fn session_exports_enabled(&self) -> bool {
        self.session_export_policy().is_some()
    }

    pub(crate) fn command_visible(&self, id: &str) -> bool {
        let export_shown = !SESSION_EXPORT_COMMANDS.contains(&id) || self.session_exports_enabled();
        export_shown && self.improve_command_visible(id)
    }

    fn exports_disabled_notice(&mut self) {
        self.last_event = Some(String::from(EXPORTS_DISABLED_MESSAGE));
        self.toast(EXPORTS_DISABLED_MESSAGE);
    }

    fn note_export_error(&mut self, error: &SessionExportError) {
        if error.is_disabled()
            && let Some(policy) = self.session_export_policy.as_mut()
        {
            policy.enabled = false;
        }
    }

    pub(crate) fn open_share_dialog(&mut self) -> Option<Effect> {
        let Some(policy) = self.session_export_policy().cloned() else {
            self.exports_disabled_notice();
            return None;
        };
        let Some(session_id) = self.current_session_id() else {
            self.toast("Open a session to share it");
            return None;
        };
        let title = self.session_title(&session_id);
        self.overlay = Some(Overlay::Share(Box::new(ShareDialog::new(
            session_id, title, &policy,
        ))));
        None
    }

    pub(crate) fn open_exports_panel(&mut self) -> Option<Effect> {
        if !self.session_exports_enabled() {
            self.exports_disabled_notice();
            return None;
        }
        self.overlay = Some(Overlay::Exports(Box::default()));
        export_effect(SessionExportEffect::List {
            scope: ExportScope::Mine,
        })
    }

    pub(crate) fn session_export_key(&mut self, code: KeyCode) -> Option<Effect> {
        match self.overlay.as_mut() {
            Some(Overlay::Share(dialog)) => {
                let session_id = dialog.session_id.clone();
                match dialog.handle_key(code) {
                    ShareCommand::None => None,
                    ShareCommand::Close => {
                        self.overlay = None;
                        None
                    }
                    ShareCommand::Search(query) => {
                        export_effect(SessionExportEffect::SearchAudience { query })
                    }
                    ShareCommand::Preview => {
                        export_effect(SessionExportEffect::Preview { session_id })
                    }
                    ShareCommand::Submit(request) => export_effect(SessionExportEffect::Export {
                        session_id,
                        request,
                    }),
                    ShareCommand::Copy(text) => {
                        self.last_copy_frame = Some(self.spinner_frame);
                        self.toast("export id copied");
                        Some(Effect::CopyToClipboard { text })
                    }
                }
            }
            Some(Overlay::Exports(panel)) => match panel.handle_key(code) {
                ExportsCommand::None => None,
                ExportsCommand::Close => {
                    self.overlay = None;
                    None
                }
                ExportsCommand::Load(scope) => export_effect(SessionExportEffect::List { scope }),
                ExportsCommand::Revoke(export_id) => {
                    export_effect(SessionExportEffect::Revoke { export_id })
                }
            },
            _ => None,
        }
    }

    pub(crate) fn session_export_event(&mut self, event: SessionExportEvent) -> Option<Effect> {
        match event {
            SessionExportEvent::Audience { query, result } => {
                if let Err(error) = &result {
                    self.note_export_error(error);
                }
                if let Some(Overlay::Share(dialog)) = self.overlay.as_mut() {
                    dialog.apply_search(&query, result);
                }
                None
            }
            SessionExportEvent::Preview(result) => {
                if let Err(error) = &result {
                    self.note_export_error(error);
                }
                if let Some(Overlay::Share(dialog)) = self.overlay.as_mut() {
                    dialog.apply_preview(result);
                }
                None
            }
            SessionExportEvent::Exported(result) => {
                if let Err(error) = &result {
                    self.note_export_error(error);
                }
                match self.overlay.as_mut() {
                    Some(Overlay::Share(dialog)) => dialog.apply_receipt(result),
                    _ => match result {
                        Ok(_) => self.toast("Session shared"),
                        Err(error) => self.toast(error.user_message()),
                    },
                }
                None
            }
            SessionExportEvent::Listed { scope, result } => {
                if let Err(error) = &result {
                    self.note_export_error(error);
                }
                if let Some(Overlay::Exports(panel)) = self.overlay.as_mut() {
                    panel.apply_list(scope, result);
                }
                None
            }
            SessionExportEvent::Revoked(result) => {
                if let Err(error) = &result {
                    self.note_export_error(error);
                }
                if result.is_ok() {
                    self.toast("Shared session revoked");
                }
                match self.overlay.as_mut() {
                    Some(Overlay::Exports(panel)) => match panel.apply_revoke(result) {
                        ExportsCommand::Load(scope) => {
                            export_effect(SessionExportEffect::List { scope })
                        }
                        _ => None,
                    },
                    _ => None,
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "session_exports_tests.rs"]
mod tests;
