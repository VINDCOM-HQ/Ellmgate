use ellmgate_client::{
    ExportScope, PurposeText, SessionExportError, SessionExportList, SessionExportStatus,
    SessionExportSummary, StatusText, display_title, owner_label,
};
use ratatui::crossterm::event::KeyCode;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExportsConfirm {
    Revoke { id: String, title: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExportsCommand {
    None,
    Close,
    Load(ExportScope),
    Revoke(String),
}

pub struct ExportsPanel {
    pub scope: ExportScope,
    pub items: Vec<SessionExportSummary>,
    pub cursor: usize,
    pub loading: bool,
    pub error: Option<String>,
    pub confirm: Option<ExportsConfirm>,
}

impl Default for ExportsPanel {
    fn default() -> Self {
        Self::new()
    }
}

impl ExportsPanel {
    pub fn new() -> Self {
        Self {
            scope: ExportScope::Mine,
            items: Vec::new(),
            cursor: 0,
            loading: true,
            error: None,
            confirm: None,
        }
    }

    pub fn selected(&self) -> Option<&SessionExportSummary> {
        self.items.get(self.cursor)
    }

    pub fn can_revoke(&self, item: &SessionExportSummary) -> bool {
        item.permissions.revoke && item.status == SessionExportStatus::Live
    }

    pub fn handle_key(&mut self, code: KeyCode) -> ExportsCommand {
        if let Some(confirm) = self.confirm.clone() {
            return match code {
                KeyCode::Char('y') | KeyCode::Char('Y') | KeyCode::Enter => {
                    self.confirm = None;
                    match confirm {
                        ExportsConfirm::Revoke { id, .. } => {
                            self.loading = true;
                            ExportsCommand::Revoke(id)
                        }
                    }
                }
                KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                    self.confirm = None;
                    ExportsCommand::None
                }
                _ => ExportsCommand::None,
            };
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => ExportsCommand::Close,
            KeyCode::Tab | KeyCode::BackTab | KeyCode::Left | KeyCode::Right => {
                let next = match self.scope {
                    ExportScope::Mine => ExportScope::Shared,
                    ExportScope::Shared => ExportScope::Mine,
                };
                self.switch_scope(next)
            }
            KeyCode::Up => {
                self.cursor = self.cursor.saturating_sub(1);
                ExportsCommand::None
            }
            KeyCode::Down => {
                if !self.items.is_empty() {
                    self.cursor = (self.cursor + 1).min(self.items.len() - 1);
                }
                ExportsCommand::None
            }
            KeyCode::Char('g') => {
                self.loading = true;
                ExportsCommand::Load(self.scope)
            }
            KeyCode::Char('r') => self.ask_revoke(),
            _ => ExportsCommand::None,
        }
    }

    fn switch_scope(&mut self, scope: ExportScope) -> ExportsCommand {
        self.scope = scope;
        self.items.clear();
        self.cursor = 0;
        self.error = None;
        self.loading = true;
        ExportsCommand::Load(scope)
    }

    fn ask_revoke(&mut self) -> ExportsCommand {
        let Some(item) = self.selected() else {
            return ExportsCommand::None;
        };
        if !self.can_revoke(item) {
            self.error = Some(String::from("You cannot revoke this shared session"));
            return ExportsCommand::None;
        }
        self.confirm = Some(ExportsConfirm::Revoke {
            id: item.id.clone(),
            title: display_title(item),
        });
        self.error = None;
        ExportsCommand::None
    }

    pub fn apply_list(
        &mut self,
        scope: ExportScope,
        result: Result<SessionExportList, SessionExportError>,
    ) {
        if scope != self.scope {
            return;
        }
        self.loading = false;
        match result {
            Ok(page) => {
                self.items = page.data;
                self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
                self.error = None;
            }
            Err(error) => {
                self.items.clear();
                self.cursor = 0;
                self.error = Some(error.user_message());
            }
        }
    }

    pub fn apply_revoke(&mut self, result: Result<(), SessionExportError>) -> ExportsCommand {
        match result {
            Ok(()) => {
                self.loading = true;
                ExportsCommand::Load(self.scope)
            }
            Err(error) => {
                self.loading = false;
                self.error = Some(error.user_message());
                ExportsCommand::None
            }
        }
    }

    pub fn row_columns(item: &SessionExportSummary) -> [String; 5] {
        [
            display_title(item),
            item.owner
                .as_ref()
                .map(owner_label)
                .unwrap_or_else(|| String::from("unknown")),
            item.purpose.as_str().to_string(),
            item.status.label().to_string(),
            short_date(&item.expires_at),
        ]
    }
}

pub fn short_date(text: &str) -> String {
    let bytes = text.as_bytes();
    if bytes.len() >= 10 && bytes[4] == b'-' && bytes[7] == b'-' {
        return text.chars().take(10).collect();
    }
    text.to_string()
}
