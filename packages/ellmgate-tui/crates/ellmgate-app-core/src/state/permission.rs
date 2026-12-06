use super::*;

pub const ALWAYS_NOT_PERMITTED_NOTICE: &str =
    "Your administrator requires approval every time. Allow it once instead.";

impl AppState {
    pub(crate) fn answer_permission(&mut self, decision: ApprovalDecisionKind) -> Option<Effect> {
        self.answer_permission_with_message(decision, None)
    }

    pub(crate) fn answer_permission_with_message(
        &mut self,
        decision: ApprovalDecisionKind,
        message: Option<String>,
    ) -> Option<Effect> {
        let request = self.permissions.pop_front()?;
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

    pub(crate) fn always_not_permitted(&mut self, approval_id: &str) -> Option<Effect> {
        let request = self
            .last_answered_permission
            .take()
            .filter(|request| request.id == approval_id)?;
        if !self
            .permissions
            .iter()
            .any(|pending| pending.id == request.id)
        {
            self.permissions.push_front(request);
        }
        self.toast(ALWAYS_NOT_PERMITTED_NOTICE);
        None
    }

    pub(crate) fn confirm_ask_selection(&mut self) -> Option<Effect> {
        match self.permission_selected {
            0 => self.answer_permission(ApprovalDecisionKind::AllowOnce),
            1 => {
                self.permission_stage = PermissionStage::ConfirmAlways;
                self.permission_selected = 0;
                None
            }
            2 => {
                self.permission_stage = PermissionStage::Reject {
                    input: String::new(),
                };
                self.permission_selected = 0;
                None
            }
            _ => self.answer_permission(ApprovalDecisionKind::Deny),
        }
    }

    pub(crate) fn permission_key(&mut self, code: KeyCode) -> Option<Effect> {
        match self.permission_stage.clone() {
            PermissionStage::Ask => match code {
                KeyCode::Up | KeyCode::Char('k') => {
                    self.permission_selected = self
                        .permission_selected
                        .checked_sub(1)
                        .unwrap_or(Self::PERMISSION_ASK_OPTIONS - 1);
                    None
                }
                KeyCode::Down | KeyCode::Char('j') => {
                    self.permission_selected =
                        (self.permission_selected + 1) % Self::PERMISSION_ASK_OPTIONS;
                    None
                }
                KeyCode::Enter => self.confirm_ask_selection(),
                KeyCode::Char('y') | KeyCode::Char('Y') => {
                    self.answer_permission(ApprovalDecisionKind::AllowOnce)
                }
                KeyCode::Char('a') | KeyCode::Char('A') => {
                    self.permission_stage = PermissionStage::ConfirmAlways;
                    self.permission_selected = 0;
                    None
                }
                KeyCode::Char('d') | KeyCode::Char('D') => {
                    self.permission_stage = PermissionStage::Reject {
                        input: String::new(),
                    };
                    self.permission_selected = 0;
                    None
                }
                KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                    self.answer_permission(ApprovalDecisionKind::Deny)
                }
                _ => None,
            },
            PermissionStage::ConfirmAlways => match code {
                KeyCode::Up | KeyCode::Down | KeyCode::Char('k') | KeyCode::Char('j') => {
                    self.permission_selected =
                        (self.permission_selected + 1) % Self::PERMISSION_CONFIRM_OPTIONS;
                    None
                }
                KeyCode::Enter => {
                    if self.permission_selected == 0 {
                        self.answer_permission(ApprovalDecisionKind::AllowAlways)
                    } else {
                        self.permission_stage = PermissionStage::Ask;
                        self.permission_selected = 0;
                        None
                    }
                }
                KeyCode::Char('y') | KeyCode::Char('Y') => {
                    self.answer_permission(ApprovalDecisionKind::AllowAlways)
                }
                KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                    self.permission_stage = PermissionStage::Ask;
                    self.permission_selected = 0;
                    None
                }
                _ => None,
            },
            PermissionStage::Reject { input } => match code {
                KeyCode::Enter => {
                    let message = input.trim().to_string();
                    let message = (!message.is_empty()).then_some(message);
                    self.answer_permission_with_message(ApprovalDecisionKind::Deny, message)
                }
                KeyCode::Backspace => {
                    if let PermissionStage::Reject { input } = &mut self.permission_stage {
                        input.pop();
                    }
                    None
                }
                KeyCode::Char(c) => {
                    if let PermissionStage::Reject { input } = &mut self.permission_stage {
                        input.push(c);
                    }
                    None
                }
                KeyCode::Esc => {
                    self.permission_stage = PermissionStage::Ask;
                    self.permission_selected = 0;
                    None
                }
                _ => None,
            },
        }
    }
}
