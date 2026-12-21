use super::*;

pub const NOTHING_WAITING: &str = "Nothing is waiting on you.";
pub const PARKED_NOTICE: &str = "Back to the message box · Ctrl+L to answer it later";

impl AppState {
    pub(crate) fn is_background_request(&self, session_id: &str, root: Option<&str>) -> bool {
        self.question_session()
            .is_some_and(|open| session_id != open && root == Some(open))
    }

    fn is_opened(&self, id: &str) -> bool {
        self.harness.opened_request.as_deref() == Some(id)
    }

    fn parked_approval(&self, request: &ApprovalRequest) -> bool {
        self.is_background_request(&request.session_id, request.root_session_id.as_deref())
            && !self.is_opened(&request.id)
    }

    pub fn blocking_permission_index(&self) -> Option<usize> {
        self.permissions
            .iter()
            .position(|request| !self.parked_approval(request))
    }

    pub fn blocking_permission(&self) -> Option<&ApprovalRequest> {
        self.permissions.get(self.blocking_permission_index()?)
    }

    pub fn blocking_permission_count(&self) -> usize {
        self.permissions
            .iter()
            .filter(|request| !self.parked_approval(request))
            .count()
    }

    pub fn request_blocks(&self) -> bool {
        self.blocking_permission().is_some() || self.active_question().is_some()
    }

    pub fn request_opened_from_dock(&self, id: &str) -> bool {
        self.is_opened(id)
    }

    pub fn background_question(&self) -> Option<&QuestionState> {
        let open = self.question_session()?;
        self.questions.iter().find(|question| {
            question.session_id != open
                && question.root_session_id.as_deref() == Some(open)
                && !self.is_opened(&question.id)
        })
    }

    fn background_approval(&self) -> Option<&ApprovalRequest> {
        self.permissions
            .iter()
            .find(|request| self.parked_approval(request))
    }

    pub fn waiting_card(&self) -> Option<WaitingCard<'_>> {
        if let Some(request) = self.background_approval() {
            return Some(WaitingCard::Approval(request));
        }
        if let Some(question) = self.background_question() {
            return Some(WaitingCard::Question(question));
        }
        self.pending_lesson().map(WaitingCard::Lesson)
    }

    pub fn waiting_count(&self) -> usize {
        let approvals = self
            .permissions
            .iter()
            .filter(|request| self.parked_approval(request))
            .count();
        let questions = self.question_session().map_or(0, |open| {
            self.questions
                .iter()
                .filter(|question| {
                    question.session_id != open
                        && question.root_session_id.as_deref() == Some(open)
                        && !self.is_opened(&question.id)
                })
                .count()
        });
        approvals + questions + usize::from(self.pending_lesson().is_some())
    }

    pub(crate) fn open_waiting(&mut self) -> Option<Effect> {
        let opened = match self.waiting_card() {
            Some(WaitingCard::Approval(request)) => Some(request.id.clone()),
            Some(WaitingCard::Question(question)) => Some(question.id.clone()),
            Some(WaitingCard::Lesson(lesson)) => {
                let prompt = crate::dialog::LessonPrompt::of(lesson);
                self.overlay = Some(Overlay::Lesson(prompt));
                return None;
            }
            None => {
                self.toast(NOTHING_WAITING);
                return None;
            }
        };
        self.harness.opened_request = opened;
        self.permission_stage = PermissionStage::Ask;
        self.permission_selected = 0;
        None
    }

    pub(crate) fn park_opened_request(&mut self, code: KeyCode) -> bool {
        if code != KeyCode::Tab {
            return false;
        }
        let Some(opened) = self.harness.opened_request.clone() else {
            return false;
        };
        let showing_permission = self
            .blocking_permission()
            .is_some_and(|request| request.id == opened);
        let showing_question = self
            .active_question()
            .is_some_and(|question| question.id == opened);
        if !showing_permission && !showing_question {
            return false;
        }
        self.harness.opened_request = None;
        self.permission_stage = PermissionStage::Ask;
        self.permission_selected = 0;
        self.focus = Focus::Composer;
        self.toast(PARKED_NOTICE);
        true
    }
}
