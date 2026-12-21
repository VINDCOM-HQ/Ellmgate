use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionOption {
    AllowOnce,
    AllowForSession,
    RejectWithReason,
    Reject,
}

impl PermissionOption {
    pub fn key_hint(self) -> &'static str {
        match self {
            Self::AllowOnce => "y",
            Self::AllowForSession => "a",
            Self::RejectWithReason => "d",
            Self::Reject => "n",
        }
    }

    pub fn label(self, request: &ApprovalRequest) -> &'static str {
        match self {
            Self::AllowOnce => "allow once",
            Self::AllowForSession => session_option_label(request),
            Self::RejectWithReason => "reject with reason",
            Self::Reject => "reject",
        }
    }
}

const SHELL_PERMISSION: &str = "bash";

pub fn session_option_label(request: &ApprovalRequest) -> &'static str {
    if request.permission == SHELL_PERMISSION {
        "allow this exact command for this session"
    } else {
        "allow this exact call for this session"
    }
}

pub fn session_confirm_heading(request: &ApprovalRequest) -> &'static str {
    if request.permission == SHELL_PERMISSION {
        "Allow only this exact command for the rest of this session:"
    } else {
        "Allow only this exact call for the rest of this session:"
    }
}

pub const SESSION_CONFIRM_NOTE: &str = "Anything else still asks you first.";

pub fn session_patterns(request: &ApprovalRequest) -> &[String] {
    if request.always_patterns.is_empty() {
        &request.patterns
    } else {
        &request.always_patterns
    }
}

pub fn options_for(request: &ApprovalRequest) -> Vec<PermissionOption> {
    let session = request
        .allow_for_session
        .then_some(PermissionOption::AllowForSession);
    std::iter::once(PermissionOption::AllowOnce)
        .chain(session)
        .chain([PermissionOption::RejectWithReason, PermissionOption::Reject])
        .collect()
}

impl AppState {
    pub fn permission_options(&self) -> Vec<PermissionOption> {
        self.blocking_permission()
            .map(options_for)
            .unwrap_or_default()
    }

    pub fn permission_offers_session(&self) -> bool {
        self.blocking_permission()
            .is_some_and(|request| request.allow_for_session)
    }

    pub fn permission_key_hint(&self) -> &'static str {
        if self.permission_offers_session() {
            "y allow once · a this session · n reject"
        } else {
            "y allow once · n reject"
        }
    }

    pub(crate) fn answer_permission(&mut self, decision: ApprovalDecisionKind) -> Option<Effect> {
        self.answer_permission_with_message(decision, None)
    }

    pub(crate) fn answer_permission_with_message(
        &mut self,
        decision: ApprovalDecisionKind,
        message: Option<String>,
    ) -> Option<Effect> {
        let index = self.blocking_permission_index()?;
        let request = self.permissions.remove(index)?;
        self.permission_stage = PermissionStage::Ask;
        self.permission_selected = 0;
        self.last_answered_permission = Some(request.clone());
        Some(Effect::RespondPermission {
            session_id: request.session_id,
            permission_id: request.id,
            decision,
            message,
        })
    }

    pub(crate) fn session_approval_refused(&mut self, approval_id: &str) -> Option<Effect> {
        let request = self
            .last_answered_permission
            .take()
            .filter(|request| request.id == approval_id)?;
        let once_only = ApprovalRequest {
            allow_for_session: false,
            always_patterns: Vec::new(),
            ..request
        };
        let without_it: VecDeque<ApprovalRequest> = self
            .permissions
            .iter()
            .filter(|pending| pending.id != once_only.id)
            .cloned()
            .collect();
        self.permissions = std::iter::once(once_only).chain(without_it).collect();
        self.permission_stage = PermissionStage::Ask;
        self.permission_selected = 0;
        None
    }

    fn choose_permission_option(&mut self, option: PermissionOption) -> Option<Effect> {
        match option {
            PermissionOption::AllowOnce => self.answer_permission(ApprovalDecisionKind::AllowOnce),
            PermissionOption::AllowForSession => {
                if self.permission_offers_session() {
                    self.permission_stage = PermissionStage::ConfirmAlways;
                    self.permission_selected = 0;
                }
                None
            }
            PermissionOption::RejectWithReason => {
                self.permission_stage = PermissionStage::Reject {
                    input: String::new(),
                };
                self.permission_selected = 0;
                None
            }
            PermissionOption::Reject => self.answer_permission(ApprovalDecisionKind::Deny),
        }
    }

    pub(crate) fn confirm_ask_selection(&mut self) -> Option<Effect> {
        let option = self
            .permission_options()
            .get(self.permission_selected)
            .copied()?;
        self.choose_permission_option(option)
    }

    fn move_permission_selection(&mut self, forward: bool) {
        let count = self.permission_options().len().max(1);
        self.permission_selected = if forward {
            (self.permission_selected + 1) % count
        } else {
            self.permission_selected
                .checked_sub(1)
                .unwrap_or(count - 1)
                .min(count - 1)
        };
    }

    fn back_to_ask(&mut self) -> Option<Effect> {
        self.permission_stage = PermissionStage::Ask;
        self.permission_selected = 0;
        None
    }

    fn ask_stage_key(&mut self, code: KeyCode) -> Option<Effect> {
        match code {
            KeyCode::Up | KeyCode::Char('k') => {
                self.move_permission_selection(false);
                None
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.move_permission_selection(true);
                None
            }
            KeyCode::Enter => self.confirm_ask_selection(),
            KeyCode::Char('y') | KeyCode::Char('Y') => {
                self.choose_permission_option(PermissionOption::AllowOnce)
            }
            KeyCode::Char('a') | KeyCode::Char('A') => {
                self.choose_permission_option(PermissionOption::AllowForSession)
            }
            KeyCode::Char('d') | KeyCode::Char('D') => {
                self.choose_permission_option(PermissionOption::RejectWithReason)
            }
            KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                self.choose_permission_option(PermissionOption::Reject)
            }
            _ => None,
        }
    }

    fn confirm_session_stage_key(&mut self, code: KeyCode) -> Option<Effect> {
        match code {
            KeyCode::Up | KeyCode::Down | KeyCode::Char('k') | KeyCode::Char('j') => {
                self.permission_selected =
                    (self.permission_selected + 1) % Self::PERMISSION_CONFIRM_OPTIONS;
                None
            }
            KeyCode::Enter if self.permission_selected == 0 => {
                self.answer_permission(ApprovalDecisionKind::AllowAlways)
            }
            KeyCode::Enter => self.back_to_ask(),
            KeyCode::Char('y') | KeyCode::Char('Y') => {
                self.answer_permission(ApprovalDecisionKind::AllowAlways)
            }
            KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => self.back_to_ask(),
            _ => None,
        }
    }

    fn reject_stage_key(&mut self, code: KeyCode, input: String) -> Option<Effect> {
        match code {
            KeyCode::Enter => {
                let message = input.trim().to_string();
                let message = (!message.is_empty()).then_some(message);
                self.answer_permission_with_message(ApprovalDecisionKind::Deny, message)
            }
            KeyCode::Backspace => {
                let mut shorter = input;
                shorter.pop();
                self.permission_stage = PermissionStage::Reject { input: shorter };
                None
            }
            KeyCode::Char(c) => {
                self.permission_stage = PermissionStage::Reject {
                    input: format!("{input}{c}"),
                };
                None
            }
            KeyCode::Esc => self.back_to_ask(),
            _ => None,
        }
    }

    pub(crate) fn permission_key(&mut self, code: KeyCode) -> Option<Effect> {
        if self.park_opened_request(code) {
            return None;
        }
        match self.permission_stage.clone() {
            PermissionStage::Ask => self.ask_stage_key(code),
            PermissionStage::ConfirmAlways => self.confirm_session_stage_key(code),
            PermissionStage::Reject { input } => self.reject_stage_key(code, input),
        }
    }
}

#[cfg(test)]
#[path = "permission_tests.rs"]
mod tests;
